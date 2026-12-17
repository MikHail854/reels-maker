/**
 * Main-thread side of the face workers (prd 3.2.2, 3.2.6, 3.13).
 *
 * A {@link WorkerPool} sized `min(4, hardwareConcurrency − 1)` (1 on iOS), not a single worker like
 * the embedding: MediaPipe runs single-threaded on the CPU delegate and the models are small
 * (≈ 4 MB), so throughput scales with workers while each instance stays cheap. Every worker loads
 * the models on its first task; the first worker is initialized by {@link startFaces} to decide
 * between ready and degraded. Cancel terminates the running worker (pool, prd 3.13).
 *
 * Degraded (prd 3.2.6): models unavailable → every item gets `faces = null` and
 * {@link FacesClient.warning} holds `E_MODEL_LOAD_FAILED` (UI: «ИИ-модель недоступна — отбор будет
 * проще»); `onDegraded` listeners fire once. Mid-run failures never abort the run: a worker that
 * fails to load, a failed inference or a worker crash gives `faces = null` for that item and sets the
 * warning; the pool keeps serving with fresh workers until {@link MAX_CONSECUTIVE_FACE_FAILURES}
 * failures in a row, then it is shut down and every later item gets null (no model reload per item).
 * A bad input gives null for that item only, without a warning.
 *
 * Caching: `faces = null` produced while the client is degraded (`warning !== null`) means "not
 * analyzed", not "no faces": it must not be cached under {@link FacesClient.identity}.
 *
 * Identity model (prd 3.16.3): the first worker loads it as `optional`. When it is unavailable the
 * client stays ready (faces with null identities), {@link FacesClient.identity} carries the
 * `identity:none` tag and the `E_MODEL_LOAD_FAILED` warning is raised (status `degraded`, as for
 * any warning); later workers skip it (`off`). When it loaded, later workers must load it too
 * (`required`), so every face of the run has identities.
 */
import { AppError, deserializeAppError, type Faces, isAppError } from '@trip-pack/core';
import * as Comlink from 'comlink';

import type {
  FacesAnalysis,
  FacesInitResult,
  FacesInput,
  FacesWorkerApi,
  FacesWorkerInit,
} from './facesWorkerMain';
import { modelLoadFailed } from './models';
import { WorkerPool, type WorkerPoolOptions } from './pool';

/** Options of {@link startFaces}. */
export type FacesClientOptions = Omit<WorkerPoolOptions, 'createWorker'> & {
  readonly init: FacesWorkerInit;
  /** Default: a module worker running `faces.worker.ts`. */
  readonly createWorker?: (() => Worker) | undefined;
  /** Aborts the start (terminates the workers). */
  readonly signal?: AbortSignal | undefined;
};

/** Consecutive failed items (crash / inference failure) after which the pool is shut down. */
export const MAX_CONSECUTIVE_FACE_FAILURES = 3;

/** Handle of the face workers. */
export type FacesClient = {
  /** `degraded` from the start (load failed) or once any mid-run failure set {@link warning}. */
  readonly status: 'ready' | 'degraded';
  readonly activity?: WorkerPool<FacesWorkerApi>['activity'];
  /**
   * Face model identity for the analysis cache key; null when the models never loaded. Stays set
   * after a mid-run degrade: null faces produced while degraded must not be cached under it.
   */
  readonly identity: string | null;
  /** First `E_MODEL_LOAD_FAILED` (prd §4: warning), or null while ready. */
  readonly warning: AppError | null;
  /** Calls `listener` once when the client degrades (at once if it already is). */
  onDegraded(listener: (warning: AppError) => void): void;
  /**
   * Faces of a decoded, upright tier-2 image (prd 2.2, 3.2.2); null when the models are unavailable,
   * the item failed, or the input was invalid (prd 3.2.6). Takes ownership of `input` (a bitmap is
   * transferred or closed; a pixel buffer is transferred).
   *
   * @throws AppError `E_CANCELLED` on abort or after dispose (never for item failures)
   */
  analyze(input: FacesInput, signal?: AbortSignal): Promise<Faces | null>;
  /** Terminates the workers; in-flight and later calls reject with `E_CANCELLED`. Idempotent. */
  dispose(): void;
};

function defaultWorker(): Worker {
  return new Worker(new URL('./faces.worker.ts', import.meta.url), { type: 'module' });
}

function isBitmap(input: FacesInput): input is ImageBitmap {
  return typeof ImageBitmap !== 'undefined' && input instanceof ImageBitmap;
}

/** Closes a bitmap that was never transferred (a transferred one is detached: no-op). */
function release(input: FacesInput): void {
  if (isBitmap(input)) input.close();
}

/**
 * The input in transferable form: pixels that are a view into a larger buffer (or a
 * SharedArrayBuffer) are copied into an exact-fit ArrayBuffer first.
 */
function transferable(input: FacesInput): FacesInput {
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
  return new AppError('E_CANCELLED', 'Face analysis cancelled');
}

type Ready =
  | { readonly identity: string; readonly identityWarning: AppError | null }
  | { readonly warning: AppError };

async function initFirst(
  pool: WorkerPool<FacesWorkerApi>,
  options: FacesClientOptions,
): Promise<Ready> {
  try {
    const init: FacesWorkerInit = { ...options.init, identityModel: 'optional' };
    const result = await pool.run(async (api): Promise<FacesInitResult> => await api.init(init), {
      signal: options.signal,
    });
    if (result.status === 'degraded') return { warning: deserializeAppError(result.error) };
    const { identityWarning } = result;
    return {
      identity: result.identity,
      identityWarning: identityWarning === null ? null : deserializeAppError(identityWarning),
    };
  } catch (error) {
    if (isAppError(error) && error.code === 'E_CANCELLED') throw error;
    return { warning: modelLoadFailed('faces', 'session', 'face worker failed', { cause: error }) };
  }
}

/** Warning state shared by both clients: set once, listeners fire once. */
class Degradation {
  private current: AppError | null = null;
  private readonly listeners: Array<(warning: AppError) => void> = [];

  get warning(): AppError | null {
    return this.current;
  }

  set(warning: AppError): void {
    if (this.current !== null) return;
    this.current = warning;
    this.listeners.splice(0).forEach((listener) => listener(warning));
  }

  onDegraded(listener: (warning: AppError) => void): void {
    if (this.current !== null) listener(this.current);
    else this.listeners.push(listener);
  }
}

function degradedClient(warning: AppError): FacesClient {
  let disposed = false;
  const state = new Degradation();
  state.set(warning);
  return {
    status: 'degraded',
    identity: null,
    warning,
    onDegraded: (listener) => state.onDegraded(listener),
    analyze(input, signal) {
      release(input);
      if (disposed || signal?.aborted === true) return Promise.reject(cancelled());
      return Promise.resolve(null);
    },
    dispose() {
      disposed = true;
    },
  };
}

/** Ready client: per-item failures give null + warning; a circuit breaker stops the pool. */
class ReadyClient implements FacesClient {
  get activity() {
    return this.pool.activity;
  }
  private readonly state = new Degradation();
  private failures = 0;
  private broken = false;
  private disposed = false;

  constructor(
    private readonly pool: WorkerPool<FacesWorkerApi>,
    private readonly init: FacesWorkerInit,
    readonly identity: string,
  ) {}

  /**
   * Identity-model-only warning (prd 3.16.3), kept apart from {@link state} so a later faces
   * failure still sets (and reports) its own warning.
   */
  private identityWarning: AppError | null = null;

  get status(): 'ready' | 'degraded' {
    return this.warning === null ? 'ready' : 'degraded';
  }

  /** The faces warning when there is one, else the identity-only warning. */
  get warning(): AppError | null {
    return this.state.warning ?? this.identityWarning;
  }

  /** `listener` gets the identity-only warning (at once) and, once, a faces warning. */
  onDegraded(listener: (warning: AppError) => void): void {
    if (this.identityWarning !== null) listener(this.identityWarning);
    this.state.onDegraded(listener);
  }

  async analyze(input: FacesInput, signal?: AbortSignal): Promise<Faces | null> {
    try {
      if (this.disposed || signal?.aborted === true) throw cancelled();
      if (this.broken) return null;
      const result: FacesAnalysis = await this.pool.run(
        (api) => api.analyze(transferable(input), this.init),
        { signal },
      );
      if (result.warning !== null) this.state.set(deserializeAppError(result.warning));
      else this.failures = 0;
      return result.faces;
    } catch (error) {
      return this.failed(error, signal);
    } finally {
      release(input);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.pool.dispose();
  }

  /** The identity model is unavailable (prd 3.16.3): warn once; faces keep coming. */
  degradeIdentities(warning: AppError): void {
    this.identityWarning ??= warning;
  }

  /** Cancellation propagates; any other failure is this item's null (prd 3.2.6). */
  private failed(error: unknown, signal: AbortSignal | undefined): null {
    const isCancel = isAppError(error) && error.code === 'E_CANCELLED';
    if (isCancel && (this.disposed || signal?.aborted === true || !this.broken)) throw error;
    if (isCancel) return null; // the circuit breaker shut the pool down under this call
    this.state.set(modelLoadFailed('faces', 'runtime', 'face worker crashed', { cause: error }));
    this.failures += 1;
    if (this.failures >= MAX_CONSECUTIVE_FACE_FAILURES && !this.broken) {
      this.broken = true;
      this.pool.dispose();
    }
    return null;
  }
}

/**
 * Starts the face worker pool and loads the models in its first worker (lazy: call when tier 2
 * starts). Any load/start failure yields a degraded client with an `E_MODEL_LOAD_FAILED` warning
 * (prd 3.2.6).
 *
 * @throws AppError `E_CANCELLED` when `signal` aborts during the start
 */
export async function startFaces(options: FacesClientOptions): Promise<FacesClient> {
  const { init, createWorker, signal, ...poolOptions } = options;
  if (signal?.aborted === true) throw cancelled();
  const pool = new WorkerPool<FacesWorkerApi>({
    name: 'face worker',
    ...poolOptions,
    createWorker: createWorker ?? defaultWorker,
  });
  let ready: Ready;
  try {
    ready = await initFirst(pool, options);
  } catch (error) {
    pool.dispose();
    throw error;
  }
  if ('identity' in ready) {
    // Later workers follow the first one (prd 3.16.3): all with identities, or none.
    const identityModel = ready.identityWarning === null ? 'required' : 'off';
    const client = new ReadyClient(pool, { ...init, identityModel }, ready.identity);
    if (ready.identityWarning !== null) client.degradeIdentities(ready.identityWarning);
    return client;
  }
  pool.dispose();
  return degradedClient(ready.warning);
}
