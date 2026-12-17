/**
 * Main-thread side of the embedding worker. One worker for the whole run: the model (89 MB) and
 * its session are loaded once and ORT parallelizes inside the worker (4 WASM threads), so this is
 * not a pool. Embedding failure at start, a failed inference or a worker crash → degraded client:
 * every (later) item gets null ML features, {@link EmbeddingClient.warning} holds
 * `E_MODEL_LOAD_FAILED` and `onDegraded` listeners fire once (prd 3.2.6). One bad photo never
 * aborts the run.
 */
import { AppError, deserializeAppError } from '@trip-pack/core';
import * as Comlink from 'comlink';

import { type MlFeatures, NO_ML_FEATURES } from './embedding/embedder';
import type { EmbedInput, EmbedWorkerApi, EmbedWorkerInit } from './embedWorkerMain';
import { modelLoadFailed } from './models';

/** A worker (or any Comlink endpoint) that can be terminated. */
export type EmbedWorkerEndpoint = Comlink.Endpoint & { terminate(): void };

/** Options of {@link startEmbedding}. */
export type EmbeddingClientOptions = {
  readonly init: EmbedWorkerInit;
  /** Default: a module worker running `embed.worker.ts`. */
  readonly createWorker?: () => EmbedWorkerEndpoint;
};

/** Handle of the embedding worker. */
export type EmbeddingClient = {
  readonly pixelCacheHits?: number;
  readonly activity?: {
    jobs: number;
    busyMs: number;
    waitMs: number;
    peakWorkers: number;
    modelMs: number;
  };
  readonly threads?: number;
  /** `degraded` from the start (load failed) or after a mid-run failure (prd 3.2.6). */
  readonly status: 'ready' | 'degraded';
  /**
   * Model identity for the analysis cache key (planning §3); null when the model never loaded.
   * Stays set after a mid-run degrade: null features computed after it must not be cached.
   */
  readonly identity: string | null;
  /** `E_MODEL_LOAD_FAILED` once degraded (prd §4: warning); null while ready. */
  readonly warning: AppError | null;
  /**
   * Calls `listener` once when the client degrades (at once if it already is), so the orchestrator
   * can show the prd §4 warning.
   */
  onDegraded(listener: (warning: AppError) => void): void;
  /**
   * Tier-1 ML features of a decoded, upright tier-1 image (prd 3.2.1). Takes ownership of `input`
   * (a bitmap is transferred or closed; a pixel buffer is transferred).
   * Degraded (at start, or after an inference failure / worker crash, prd 3.2.6) → all-null
   * features; in-flight calls also resolve with null features when the client degrades.
   *
   * @throws AppError `E_CANCELLED` on abort or after dispose; `E_INTERNAL` for an invalid input
   *   (not a tier-1 image — caller bug)
   */
  analyze(input: EmbedInput, signal?: AbortSignal): Promise<MlFeatures>;
  /** Terminates the worker; in-flight and later calls reject with `E_CANCELLED`. Idempotent. */
  dispose(): void;
};

function defaultWorker(): EmbedWorkerEndpoint {
  return new Worker(new URL('./embed.worker.ts', import.meta.url), { type: 'module' });
}

function isBitmap(input: EmbedInput): input is ImageBitmap {
  return typeof ImageBitmap !== 'undefined' && input instanceof ImageBitmap;
}

function release(input: EmbedInput): void {
  if (isBitmap(input)) input.close(); // no-op on a transferred (detached) bitmap
}

/**
 * The input in transferable form: pixels that are a view into a larger buffer (or a
 * SharedArrayBuffer, which cannot be transferred) are copied into an exact-fit ArrayBuffer first.
 */
function transferable(input: EmbedInput): EmbedInput {
  if (isBitmap(input)) return Comlink.transfer(input, [input]);
  const { data } = input;
  const exact =
    data.buffer instanceof ArrayBuffer &&
    data.byteOffset === 0 &&
    data.byteLength === data.buffer.byteLength;
  const own = exact ? data : new Uint8ClampedArray(data);
  return Comlink.transfer({ ...input, data: own }, [own.buffer as ArrayBuffer]);
}

function cancelled(): AppError {
  return new AppError('E_CANCELLED', 'Embedding cancelled');
}

/** Rejects with `E_INTERNAL` on the endpoint's first `error` / `messageerror` event. */
function crashWatch(endpoint: EmbedWorkerEndpoint): Promise<never> {
  return new Promise<never>((_, reject) => {
    const onCrash = (): void => reject(new AppError('E_INTERNAL', 'Embedding worker crashed'));
    endpoint.addEventListener('error', onCrash);
    endpoint.addEventListener('messageerror', onCrash);
  });
}

type WorkerHandle = {
  readonly endpoint: EmbedWorkerEndpoint;
  readonly api: Comlink.Remote<EmbedWorkerApi>;
  onCrash?: (cause: unknown) => void;
};

const DEGRADED = Symbol('degraded');

/** Client state machine: ready → degraded (once) → disposed. */
class Client implements EmbeddingClient {
  pixelCacheHits = 0;
  readonly activity = { jobs: 0, busyMs: 0, waitMs: 0, peakWorkers: 0, modelMs: 0 };
  private active = 0;
  private worker: WorkerHandle | null;
  private current: AppError | null;
  private disposed = false;
  private readonly listeners: Array<(warning: AppError) => void> = [];
  private onDisposed = (): void => {};
  private readonly disposedSignal = new Promise<never>((_, reject) => {
    this.onDisposed = () => reject(cancelled());
  });
  private onDegradedSignal = (): void => {};
  private readonly degradedSignal = new Promise<typeof DEGRADED>((resolve) => {
    this.onDegradedSignal = () => resolve(DEGRADED);
  });

  constructor(
    worker: WorkerHandle | null,
    readonly identity: string | null,
    warning: AppError | null,
    readonly threads = 0,
  ) {
    this.worker = worker;
    this.current = warning;
    this.disposedSignal.catch(() => undefined); // observed by in-flight analyze() calls only
    if (warning !== null) this.onDegradedSignal();
    if (worker) {
      worker.onCrash = (cause) => {
        this.degrade(modelLoadFailed('embedding', 'runtime', 'worker crashed', { cause }));
      };
    }
  }

  get status(): 'ready' | 'degraded' {
    return this.current === null ? 'ready' : 'degraded';
  }

  get warning(): AppError | null {
    return this.current;
  }

  onDegraded(listener: (warning: AppError) => void): void {
    if (this.current !== null) listener(this.current);
    else this.listeners.push(listener);
  }

  /** Transfer ownership to a fresh run without retaining its predecessor's listeners. */
  handoff(): Client | null {
    if (this.disposed || this.active || this.current || !this.worker) return null;
    const worker = this.worker;
    this.worker = null;
    this.listeners.length = 0;
    this.dispose();
    return new Client(worker, this.identity, null, this.threads);
  }

  async analyze(input: EmbedInput, signal?: AbortSignal): Promise<MlFeatures> {
    if (this.disposed || signal?.aborted === true) {
      release(input);
      throw cancelled();
    }
    const worker = this.worker;
    if (this.current !== null || worker === null) {
      release(input);
      return NO_ML_FEATURES;
    }
    this.active++;
    let onAbort = (): void => {};
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(cancelled());
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    try {
      const call = worker.api.analyze(transferable(input));
      const result = await Promise.race([call, this.degradedSignal, aborted, this.disposedSignal]);
      if (result === DEGRADED) return NO_ML_FEATURES;
      if (!result.ok) throw deserializeAppError(result.error);
      if (result.warning !== undefined) {
        this.degrade(deserializeAppError(result.warning));
        return NO_ML_FEATURES;
      }
      if (result.cacheHit) this.pixelCacheHits++;
      if (result.timing) {
        this.activity.jobs++;
        this.activity.modelMs += result.timing.modelMs;
        this.activity.peakWorkers = 1;
        this.activity.busyMs += result.timing.busyMs;
        this.activity.waitMs += result.timing.waitMs;
      }
      return result.features;
    } finally {
      this.active--;
      signal?.removeEventListener('abort', onAbort);
      release(input);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.onDisposed();
    this.stopWorker();
  }

  /** Switches to degraded mode once: in-flight calls get null features, listeners are told. */
  private degrade(warning: AppError): void {
    if (this.current !== null || this.disposed) return;
    this.current = warning;
    this.onDegradedSignal();
    this.stopWorker();
    this.listeners.splice(0).forEach((listener) => listener(warning));
  }

  private stopWorker(): void {
    const worker = this.worker;
    this.worker = null;
    if (worker === null) return;
    worker.api[Comlink.releaseProxy]();
    worker.endpoint.terminate();
  }
}

/** One idle session, scoped to a single model configuration. Active runs never share a client. */
export function embeddingStandby(options: EmbeddingClientOptions, canKeep: () => boolean) {
  let idle: Client | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expires = 0;
  const clear = () => {
    clearTimeout(timer);
    idle?.dispose();
    idle = null;
  };
  return {
    clear,
    start: () => {
      if (idle && idle.status === 'ready' && performance.now() < expires && canKeep()) {
        const client = idle;
        idle = null;
        clearTimeout(timer);
        return Promise.resolve(client);
      }
      clear();
      return startEmbedding(options);
    },
    retain: (client: EmbeddingClient): boolean => {
      if (idle || !canKeep() || !(client instanceof Client)) return false;
      idle = client.handoff();
      if (!idle) return false;
      expires = performance.now() + 20_000;
      timer = setTimeout(clear, 20_000);
      return true;
    },
  };
}

/**
 * Starts the embedding worker and loads the model (lazy: call when tier-1 analysis starts).
 * Never rejects: any start/load failure yields a degraded client with an `E_MODEL_LOAD_FAILED`
 * warning (prd 3.2.6).
 */
export async function startEmbedding(options: EmbeddingClientOptions): Promise<EmbeddingClient> {
  let endpoint: EmbedWorkerEndpoint | null = null;
  try {
    endpoint = (options.createWorker ?? defaultWorker)();
    const crashed = crashWatch(endpoint);
    crashed.catch(() => undefined); // observed by the client; avoid an unhandled rejection
    const api = Comlink.wrap<EmbedWorkerApi>(endpoint);
    const result = await Promise.race([api.init(options.init), crashed]);
    if (result.status === 'ready') {
      const worker: WorkerHandle = { endpoint, api };
      crashed.catch((cause: unknown) => worker.onCrash?.(cause));
      return new Client(worker, result.identity, null, result.threads);
    }
    endpoint.terminate();
    return new Client(null, null, deserializeAppError(result.error));
  } catch (error) {
    endpoint?.terminate();
    const warning = modelLoadFailed('embedding', 'session', 'worker failed to start', {
      cause: error,
    });
    return new Client(null, null, warning);
  }
}
