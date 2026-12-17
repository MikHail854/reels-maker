/**
 * Main-thread client of the decode worker (prd 3.25.1): an {@link AnalysisDecoder} whose decodes
 * run in one dedicated module worker (`decode.worker.ts`). Not a `WorkerPool`: one worker keeps the
 * per-realm HEVC budget whole, and a pool kills its worker on abort (dropping every in-flight
 * decode).
 *
 * - Files go by structured clone (no bytes copied); bitmaps come back transferred. The caller owns
 *   every returned bitmap; one that arrives after cancellation is closed here (prd 3.25.1.1).
 * - Stats (`heicPaths`, `posterStats`, `hevcQueue`, `concurrency`) are plain objects updated in
 *   place from the snapshot of every reply (prd 3.25.1.3).
 * - Abort rejects `E_CANCELLED` at once and tells the worker to abort that call; `dispose()`
 *   terminates the worker (and its nested libheif workers), pending calls reject `E_CANCELLED`
 *   (prd 3.25.1.4).
 * - No worker (no `Worker`, creation throws, startup crash or no `ready()` within
 *   {@link DECODE_WORKER_READY_TIMEOUT_MS}) → the in-thread decoder for the whole run. A crash
 *   after startup rejects the in-flight calls `E_DECODE_FAILED`; the next call starts a fresh
 *   worker (prd 3.25.1.5).
 */
import {
  AppError,
  deserializeAppError,
  type PhotoItem,
  toAppError,
  type VideoItem,
} from '@trip-pack/core';
import type { Tier1Result } from '@trip-pack/media-web';
import * as Comlink from 'comlink';

import {
  type AnalysisDecoder,
  type AnalysisDecoderOptions,
  createAnalysisDecoder,
  type DecodeBackendKind,
} from './analysisDecoder';
import {
  type DecodeReply,
  type DecodeStats,
  type DecodeWorkerApi,
  decodeStatsOf,
  emptyDecodeStats,
  type WorkerTier1,
} from './decodeWorkerMain';

/** Startup ping budget of the decode worker (planning: fallback detection, prd 3.25.1.5). */
export const DECODE_WORKER_READY_TIMEOUT_MS = 5_000;

/** A worker (or any Comlink endpoint) that can be terminated. */
export type DecodeWorkerEndpoint = Comlink.Endpoint & { terminate(): void };

/** Options of {@link createWorkerAnalysisDecoder}. */
export type WorkerAnalysisDecoderOptions = AnalysisDecoderOptions & {
  /** Default: a module worker running `decode.worker.ts`. */
  readonly createWorker?: () => DecodeWorkerEndpoint;
  /** Default {@link DECODE_WORKER_READY_TIMEOUT_MS}. */
  readonly readyTimeoutMs?: number;
  /** In-thread fallback decoder (default {@link createAnalysisDecoder}). */
  readonly createFallback?: (options: AnalysisDecoderOptions) => AnalysisDecoder;
};

/** The worker-backed decoder; `backend()` tells which path serves the run (diagnostics, tests). */
export interface WorkerAnalysisDecoder extends AnalysisDecoder {
  readonly concurrency: DecodeStats['concurrency'];
  readonly heicPaths: DecodeStats['heicPaths'];
  readonly hevcQueue: DecodeStats['hevcQueue'];
  readonly posterStats: DecodeStats['posterStats'];
  /** Forwarded to the worker (prd 3.25.1.3). */
  finished(video: boolean, remaining: number): void;
  flush(): Promise<void>;
  backendKind(): DecodeBackendKind;
  /** `worker` once the worker answered `ready()`, `thread` after a fallback. */
  backend(): Promise<'worker' | 'thread'>;
}

type Handle = {
  readonly endpoint: DecodeWorkerEndpoint;
  readonly api: Comlink.Remote<DecodeWorkerApi>;
  /** Rejecters of the in-flight calls (crash / dispose). */
  readonly calls: Map<number, (error: AppError) => void>;
  last: DecodeStats | null;
  closed: boolean;
  /** Resolves when the handle closes, so waits on its replies never hang. */
  readonly gone: Promise<void>;
  readonly leave: () => void;
};

function defaultWorker(): DecodeWorkerEndpoint {
  return new Worker(new URL('./decode.worker.ts', import.meta.url), { type: 'module' });
}

function cancelled(): AppError {
  return new AppError('E_CANCELLED', 'Decode cancelled');
}

/** Counters add up across crashed workers; `max*` fields keep the maximum. */
function addCounters<T extends Record<string, number>>(a: T, b: T): T {
  const out: Record<string, number> = { ...a };
  for (const [key, value] of Object.entries(b)) {
    out[key] = key.startsWith('max') ? Math.max(a[key] ?? 0, value) : (a[key] ?? 0) + value;
  }
  return out as T;
}

function addStats(a: DecodeStats, b: DecodeStats): DecodeStats {
  return {
    heicPaths: addCounters(a.heicPaths, b.heicPaths),
    posterStats: addCounters(a.posterStats, b.posterStats),
    hevcQueue: addCounters(a.hevcQueue, b.hevcQueue),
    concurrency: b.concurrency, // adaptive state of the live worker, not a counter
  };
}

/** Fire-and-forget RPC: a terminated / released worker is ignored. */
function notify(send: () => Promise<unknown>): void {
  try {
    send().catch(() => undefined);
  } catch {
    // proxy already released
  }
}

/** Rejects on the endpoint's first `error` / `messageerror` event (a worker crash). */
function crashWatch(endpoint: DecodeWorkerEndpoint): Promise<never> {
  const crashed = new Promise<never>((_, reject) => {
    const onCrash = (event: Event): void => {
      event.preventDefault(); // handled here: no uncaught-error report (as in pool.ts)
      reject(new AppError('E_INTERNAL', event.type));
    };
    endpoint.addEventListener('error', onCrash);
    endpoint.addEventListener('messageerror', onCrash);
  });
  crashed.catch(() => undefined); // observed by startup / the crash handler
  return crashed;
}

function timeout(ms: number): { promise: Promise<never>; clear: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AppError('E_INTERNAL', 'Decode worker not ready')), ms);
  });
  promise.catch(() => undefined);
  return { promise, clear: () => clearTimeout(timer) };
}

/** Resolves like `promise`, or rejects `E_CANCELLED` as soon as `signal` aborts. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(cancelled());
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(cancelled());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function closeTier1(result: WorkerTier1): void {
  result.bitmap.close();
  result.tier2?.close();
}

type Backend =
  | { readonly kind: 'worker'; readonly handle: Handle }
  | { readonly kind: 'thread'; readonly decoder: AnalysisDecoder };

/** Worker-backed decoder with an in-thread fallback; see the module doc. */
class WorkerDecoder implements WorkerAnalysisDecoder {
  readonly heicPaths: DecodeStats['heicPaths'];
  readonly posterStats: DecodeStats['posterStats'];
  readonly hevcQueue: DecodeStats['hevcQueue'];
  readonly concurrency: DecodeStats['concurrency'];
  /** Stats of crashed workers: their counters keep adding up (prd 3.25.1.3). */
  private carried = emptyDecodeStats();
  private starting: Promise<Handle | null> | null = null;
  private handle: Handle | null = null;
  private local: AnalysisDecoder | null = null;
  private nextCallId = 1;
  /** What served the last call (after a crash + respawn: still `worker`). */
  private served: DecodeBackendKind = 'none';
  private readonly finishing = new Set<Promise<void>>();
  private readonly life = new AbortController();

  constructor(private readonly options: WorkerAnalysisDecoderOptions) {
    const empty = emptyDecodeStats();
    this.heicPaths = empty.heicPaths;
    this.posterStats = empty.posterStats;
    this.hevcQueue = empty.hevcQueue;
    this.concurrency = empty.concurrency;
  }

  async backend(): Promise<'worker' | 'thread'> {
    return (await this.connect(this.life.signal)).kind;
  }

  async tier1(
    item: PhotoItem,
    file: File,
    keepTier2: boolean,
    signal: AbortSignal,
  ): Promise<Tier1Result> {
    const backend = await this.connect(signal);
    if (backend.kind === 'thread')
      return this.threadTier1(backend.decoder, item, file, keepTier2, signal);
    const { handle } = backend;
    const callId = this.nextCallId++;
    const r = await this.call(
      handle,
      callId,
      signal,
      () => handle.api.tier1(callId, item, file, keepTier2),
      (late) => {
        closeTier1(late);
        if (late.hasPrimary) notify(() => handle.api.dropPrimary(callId));
      },
    );
    const base = { bitmap: r.bitmap, source: r.source, tier2: r.tier2 };
    return r.hasPrimary ? { ...base, decodePrimary: this.primary(handle, callId, signal) } : base;
  }

  async tier2(item: PhotoItem, file: File, signal: AbortSignal): Promise<ImageBitmap> {
    const backend = await this.connect(signal);
    if (backend.kind === 'thread') {
      const { decoder } = backend;
      return this.inThread(decoder, () => decoder.tier2(item, file, signal));
    }
    const { handle } = backend;
    const callId = this.nextCallId++;
    const send = (): Promise<DecodeReply<ImageBitmap>> => handle.api.tier2(callId, item, file);
    return this.call(handle, callId, signal, send, (late) => late.close());
  }

  async poster(item: VideoItem, file: File, signal: AbortSignal): Promise<ImageBitmap | null> {
    const backend = await this.connect(signal);
    if (backend.kind === 'thread') {
      const { decoder } = backend;
      return this.inThread(decoder, () => decoder.poster(item, file, signal));
    }
    const { handle } = backend;
    const callId = this.nextCallId++;
    const send = (): Promise<DecodeReply<ImageBitmap | null>> =>
      handle.api.poster(callId, item, file);
    return this.call(handle, callId, signal, send, (late) => late?.close());
  }

  /** Forwarded to the worker's adaptive HEVC concurrency (prd 3.25.1.3). */
  finished(video: boolean, remaining: number): void {
    const local = this.local;
    if (local) {
      local.finished?.(video, remaining);
      this.applyStats(null, decodeStatsOf(local));
      return;
    }
    const handle = this.handle;
    if (!handle || handle.closed) return;
    const reply = Promise.race([
      handle.api.finished(video, remaining).then((stats) => this.applyStats(handle, stats)),
      handle.gone,
    ])
      .catch(() => undefined)
      .finally(() => this.finishing.delete(reply));
    this.finishing.add(reply);
  }

  /** Waits for the outstanding `finished()` replies (complete final stats, prd 3.25.1.3). */
  async flush(): Promise<void> {
    await Promise.all([...this.finishing]);
  }

  backendKind(): DecodeBackendKind {
    return this.local ? 'thread' : this.served;
  }

  clone(bitmap: ImageBitmap): Promise<ImageBitmap> {
    return createImageBitmap(bitmap);
  }

  /** Terminates the worker (and its libheif workers); pending calls reject `E_CANCELLED`. */
  dispose(): void {
    if (this.life.signal.aborted) return;
    this.life.abort();
    if (this.handle) this.close(this.handle, cancelled());
    this.local?.dispose();
  }

  /** The worker once it answered `ready()`, else the in-thread decoder (prd 3.25.1.5). */
  private async connect(signal: AbortSignal): Promise<Backend> {
    if (this.life.signal.aborted) throw cancelled();
    if (!this.local) {
      const handle = await untilAborted(
        untilAborted((this.starting ??= this.spawn()), signal),
        this.life.signal,
      );
      if (handle) {
        this.served = 'worker';
        return { kind: 'worker', handle };
      }
      this.local ??= (this.options.createFallback ?? createAnalysisDecoder)({
        heicNative: this.options.heicNative,
      });
    }
    return { kind: 'thread', decoder: this.local };
  }

  private open(): Handle | null {
    try {
      const create =
        this.options.createWorker ?? (typeof Worker === 'undefined' ? null : defaultWorker);
      if (!create) return null;
      const endpoint = create();
      const api = Comlink.wrap<DecodeWorkerApi>(endpoint);
      let leave = (): void => undefined;
      const gone = new Promise<void>((resolve) => {
        leave = resolve;
      });
      return { endpoint, api, calls: new Map(), last: null, closed: false, gone, leave };
    } catch {
      return null; // creation throws (CSP, unsupported module workers): in-thread fallback
    }
  }

  /** Creates the worker and waits for its `ready()` ping; null → in-thread fallback. */
  private async spawn(): Promise<Handle | null> {
    const handle = this.open();
    if (!handle) return null;
    const crashed = crashWatch(handle.endpoint);
    const limit = timeout(this.options.readyTimeoutMs ?? DECODE_WORKER_READY_TIMEOUT_MS);
    try {
      const ready = handle.api.ready({ heicNative: this.options.heicNative });
      await untilAborted(Promise.race([ready, crashed, limit.promise]), this.life.signal);
    } catch {
      this.close(handle, cancelled());
      return null;
    } finally {
      limit.clear();
    }
    crashed.catch(() => this.crash(handle));
    this.handle = handle;
    return handle;
  }

  /** A crash after startup: in-flight calls fail per file, the next call starts a fresh worker. */
  private crash(handle: Handle): void {
    if (handle.closed) return;
    if (handle.last) this.carried = addStats(this.carried, handle.last);
    handle.last = null;
    this.close(handle, new AppError('E_DECODE_FAILED', 'Decode worker crashed'));
  }

  private close(handle: Handle, error: AppError): void {
    if (handle.closed) return;
    handle.closed = true;
    handle.leave();
    if (this.handle === handle) {
      this.handle = null;
      this.starting = null;
    }
    [...handle.calls.values()].forEach((reject) => reject(error));
    handle.calls.clear();
    handle.api[Comlink.releaseProxy]();
    handle.endpoint.terminate();
  }

  private applyStats(handle: Handle | null, stats: DecodeStats): void {
    if (handle) {
      if (handle.closed) return;
      handle.last = stats;
    }
    const total = addStats(this.carried, stats);
    Object.assign(this.heicPaths, total.heicPaths);
    Object.assign(this.posterStats, total.posterStats);
    Object.assign(this.hevcQueue, total.hevcQueue);
    Object.assign(this.concurrency, total.concurrency);
  }

  /** One worker call: abort → `E_CANCELLED` at once + worker abort; late results released. */
  private call<T>(
    handle: Handle,
    callId: number,
    signal: AbortSignal,
    send: () => Promise<DecodeReply<T>>,
    release: (late: T) => void,
  ): Promise<T> {
    if (this.life.signal.aborted || signal.aborted) return Promise.reject(cancelled());
    if (handle.closed)
      return Promise.reject(new AppError('E_DECODE_FAILED', 'Decode worker crashed'));
    return new Promise<T>((resolve, reject) => {
      let done = false;
      const settle = (finish: () => void): boolean => {
        if (done) return false;
        done = true;
        handle.calls.delete(callId);
        signal.removeEventListener('abort', onAbort);
        finish();
        return true;
      };
      const onAbort = (): void => {
        if (settle(() => reject(cancelled()))) notify(() => handle.api.abort(callId));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      handle.calls.set(callId, (error) => settle(() => reject(error)));
      send().then(
        (reply) => {
          this.applyStats(handle, reply.stats);
          if (!reply.ok) settle(() => reject(deserializeAppError(reply.error)));
          else if (!settle(() => resolve(reply.result))) release(reply.result);
        },
        (cause: unknown) => settle(() => reject(toAppError(cause, 'Decode worker call failed'))),
      );
    });
  }

  /** `decodePrimary` of a worker tier 1: the pending primary is dropped on abort if unused. */
  private primary(handle: Handle, callId: number, signal: AbortSignal): () => Promise<ImageBitmap> {
    const drop = (): void => notify(() => handle.api.dropPrimary(callId));
    if (signal.aborted) drop();
    else signal.addEventListener('abort', drop, { once: true });
    return () => {
      signal.removeEventListener('abort', drop);
      const send = (): Promise<DecodeReply<ImageBitmap>> => handle.api.decodePrimary(callId);
      return this.call(handle, callId, signal, send, (late) => late.close());
    };
  }

  private async threadTier1(
    decoder: AnalysisDecoder,
    item: PhotoItem,
    file: File,
    keepTier2: boolean,
    signal: AbortSignal,
  ): Promise<Tier1Result> {
    const r = await this.inThread(decoder, () => decoder.tier1(item, file, keepTier2, signal));
    const primary = r.decodePrimary;
    return primary ? { ...r, decodePrimary: () => this.inThread(decoder, primary) } : r;
  }

  private async inThread<T>(decoder: AnalysisDecoder, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } finally {
      this.applyStats(null, decodeStatsOf(decoder));
    }
  }
}

/**
 * Creates the decode-worker client (prd 3.25.1). The worker starts lazily on the first call; the
 * caller disposes the decoder at the end of the run (cancel, reset).
 */
export function createWorkerAnalysisDecoder(
  options: WorkerAnalysisDecoderOptions,
): WorkerAnalysisDecoder {
  return new WorkerDecoder(options);
}
