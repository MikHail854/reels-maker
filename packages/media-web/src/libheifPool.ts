/**
 * Pool of libheif workers (prd 3.2.4, planning §3 memory mitigation): at most
 * {@link MAX_LIBHEIF_WORKERS} workers, one decode per worker at a time (prd 3.13), each worker
 * recycled after {@link LIBHEIF_RECYCLE_AFTER} decodes (its wasm heap never shrinks). Workers are
 * created lazily on the first decode, so libheif is never loaded when no HEIC needs it.
 *
 * Abort of a running decode terminates its worker (prd 3.13) and rejects with `E_CANCELLED`; a
 * timeout or a crash terminates it and rejects with `E_DECODE_FAILED`; the slot gets a fresh
 * worker on the next job.
 */
import { AppError, deserializeAppError } from '@trip-pack/core';

import { cancelledError } from './async';
import { LIBHEIF_RECYCLE_AFTER, LIBHEIF_TIMEOUT_MS, MAX_LIBHEIF_WORKERS } from './decodeConstants';
import { type HeicWorkerRequest, isHeicWorkerResponse } from './heicProtocol';

/** Options of {@link LibheifPool}. */
export type LibheifPoolOptions = {
  /** Workers at most (clamped to 1..{@link MAX_LIBHEIF_WORKERS}). */
  readonly maxWorkers?: number;
  readonly recycleAfter?: number;
  readonly timeoutMs?: number;
  /** Worker factory (tests); default: a module worker running `heic.worker.ts`. */
  readonly createWorker?: () => Worker;
};

type Job = {
  readonly request: Omit<HeicWorkerRequest, 'type' | 'id'>;
  readonly signal: AbortSignal | undefined;
  readonly resolve: (bitmap: ImageBitmap) => void;
  readonly reject: (error: AppError) => void;
  onAbort?: () => void;
};

type Slot = {
  worker: Worker | null;
  uses: number;
  job: { readonly id: number; readonly job: Job; timer: ReturnType<typeof setTimeout> } | null;
};

function defaultWorker(): Worker {
  return new Worker(new URL('./heic.worker.ts', import.meta.url), { type: 'module' });
}

/** Lazily started, recycling libheif worker pool. */
export class LibheifPool {
  private readonly slots: Slot[];
  private readonly queue: Job[] = [];
  private readonly recycleAfter: number;
  private readonly timeoutMs: number;
  private readonly createWorker: () => Worker;
  private nextId = 1;
  private disposed = false;

  constructor(options: LibheifPoolOptions = {}) {
    const n = Math.min(
      MAX_LIBHEIF_WORKERS,
      Math.max(1, Math.floor(options.maxWorkers ?? MAX_LIBHEIF_WORKERS)),
    );
    this.slots = Array.from({ length: n }, () => ({ worker: null, uses: 0, job: null }));
    this.recycleAfter = Math.max(1, options.recycleAfter ?? LIBHEIF_RECYCLE_AFTER);
    this.timeoutMs = options.timeoutMs ?? LIBHEIF_TIMEOUT_MS;
    this.createWorker = options.createWorker ?? defaultWorker;
  }

  /** Live workers (for tests/diagnostics). */
  get workerCount(): number {
    return this.slots.filter((s) => s.worker !== null).length;
  }

  /**
   * Decodes the primary item (`itemId` null) or item `itemId` → upright bitmap, long side ≤
   * `longSidePx`. The caller owns the bitmap.
   *
   * @throws AppError `E_DECODE_FAILED`, `E_OUT_OF_MEMORY`, `E_CANCELLED`
   */
  decode(
    file: Blob,
    itemId: number | null,
    longSidePx: number,
    signal?: AbortSignal,
  ): Promise<ImageBitmap> {
    if (this.disposed) return Promise.reject(cancelledError('libheif pool disposed'));
    if (signal?.aborted === true) return Promise.reject(cancelledError());
    return new Promise<ImageBitmap>((resolve, reject) => {
      const job: Job = { request: { file, itemId, longSidePx }, signal, resolve, reject };
      job.onAbort = () => this.abort(job);
      signal?.addEventListener('abort', job.onAbort, { once: true });
      this.queue.push(job);
      this.dispatch();
    });
  }

  /** Rejects every pending decode with `E_CANCELLED` and terminates all workers. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const job of this.queue.splice(0))
      this.settle(job, cancelledError('libheif pool disposed'));
    for (const slot of this.slots) {
      const running = slot.job;
      this.kill(slot);
      if (running) this.settle(running.job, cancelledError('libheif pool disposed'));
    }
  }

  private settle(job: Job, result: ImageBitmap | AppError): void {
    if (job.onAbort) job.signal?.removeEventListener('abort', job.onAbort);
    if (result instanceof AppError) job.reject(result);
    else job.resolve(result);
  }

  private abort(job: Job): void {
    const queued = this.queue.indexOf(job);
    if (queued >= 0) {
      this.queue.splice(queued, 1);
      this.settle(job, cancelledError());
      return;
    }
    const slot = this.slots.find((s) => s.job?.job === job);
    if (!slot) return;
    this.kill(slot); // prd 3.13: on cancel terminate workers
    this.settle(job, cancelledError());
    this.dispatch();
  }

  private kill(slot: Slot): void {
    if (slot.job) clearTimeout(slot.job.timer);
    slot.job = null;
    slot.worker?.terminate();
    slot.worker = null;
    slot.uses = 0;
  }

  private fail(slot: Slot, error: AppError): void {
    const running = slot.job;
    this.kill(slot);
    if (running) this.settle(running.job, error);
    this.dispatch();
  }

  private spawn(slot: Slot): Worker {
    const worker = this.createWorker();
    worker.addEventListener('message', (event: MessageEvent<unknown>) =>
      this.onMessage(slot, worker, event.data),
    );
    worker.addEventListener('error', (event: Event) => {
      event.preventDefault();
      if (slot.worker === worker)
        this.fail(
          slot,
          new AppError('E_DECODE_FAILED', 'libheif worker crashed', {
            details: { reason: 'worker crashed' },
          }),
        );
    });
    worker.addEventListener('messageerror', () => {
      if (slot.worker === worker)
        this.fail(
          slot,
          new AppError('E_DECODE_FAILED', 'libheif worker message could not be decoded'),
        );
    });
    return worker;
  }

  private onMessage(slot: Slot, worker: Worker, data: unknown): void {
    if (!isHeicWorkerResponse(data)) return;
    const running = slot.job;
    if (slot.worker !== worker || running?.id !== data.id) {
      if (data.type === 'decoded') data.bitmap.close(); // stale result
      return;
    }
    clearTimeout(running.timer);
    slot.job = null;
    slot.uses++;
    // Recycle after N decodes (grown wasm heap) and after any failure: libheif's state after an
    // error (e.g. an allocation failure or an async throw) is not trusted.
    if (slot.uses >= this.recycleAfter || data.type === 'failed') this.kill(slot);
    this.settle(
      running.job,
      data.type === 'decoded' ? data.bitmap : deserializeAppError(data.error),
    );
    this.dispatch();
  }

  private dispatch(): void {
    for (const slot of this.slots) {
      while (!this.disposed && slot.job === null && this.queue.length > 0) {
        const job = this.queue.shift();
        if (job) this.start(slot, job);
      }
    }
  }

  /** Starts `job` on `slot`; a worker that cannot start fails the job with `E_INTERNAL`. */
  private start(slot: Slot, job: Job): void {
    let worker: Worker;
    try {
      worker = slot.worker ?? this.spawn(slot);
      slot.worker = worker;
    } catch (cause) {
      this.settle(job, new AppError('E_INTERNAL', 'libheif worker could not start', { cause }));
      return;
    }
    const id = this.nextId++;
    const timer = setTimeout(() => {
      this.fail(
        slot,
        new AppError('E_DECODE_FAILED', 'libheif decode timed out', {
          details: { reason: 'timeout' },
        }),
      );
    }, this.timeoutMs);
    slot.job = { id, job, timer };
    const message: HeicWorkerRequest = { type: 'decode', id, ...job.request };
    try {
      worker.postMessage(message);
    } catch (cause) {
      this.kill(slot);
      this.settle(
        job,
        new AppError('E_INTERNAL', 'libheif worker message could not be sent', { cause }),
      );
    }
  }
}
