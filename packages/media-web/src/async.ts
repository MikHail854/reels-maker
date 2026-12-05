/** Cancellation, timeouts and a decoder semaphore for the decode paths (reels-conventions §3–4). */
import { AppError } from '@trip-pack/core';

import { MAX_HEVC_DECODERS } from './decodeConstants';

/** `E_CANCELLED` with a diagnostic message. */
export function cancelledError(what = 'Decode cancelled'): AppError {
  return new AppError('E_CANCELLED', what);
}

/** Throws `E_CANCELLED` when `signal` is aborted. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw cancelledError();
}

/** `value` if it is an Error, else an Error carrying it as `cause`. */
export function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error('Non-error rejection', { cause: value });
}

/** Options of {@link guard}. */
export type GuardOptions<T> = {
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
  /** Error raised on timeout. */
  readonly timeoutError?: () => AppError;
  /** Called once when the guard gives up (abort/timeout), e.g. to close a decoder. */
  readonly onGiveUp?: () => void;
  /** Releases a value that arrives after the guard gave up (e.g. `bitmap.close()`). */
  readonly disposeLate?: (value: T) => void;
};

/**
 * Races `work` against `signal` (→ `E_CANCELLED`) and a timeout (→ `timeoutError`, default
 * `E_DECODE_FAILED`). A result that arrives after giving up is passed to `disposeLate`.
 */
export function guard<T>(work: Promise<T>, options: GuardOptions<T>): Promise<T> {
  const { signal, timeoutMs, onGiveUp, disposeLate } = options;
  if (signal?.aborted === true) {
    onGiveUp?.();
    void work.then(
      (v) => disposeLate?.(v),
      () => undefined,
    );
    return Promise.reject(cancelledError());
  }
  return new Promise<T>((resolve, reject) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (): boolean => {
      if (done) return false;
      done = true;
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      return true;
    };
    const giveUp = (error: AppError): void => {
      if (!finish()) return;
      onGiveUp?.();
      reject(error);
    };
    const onAbort = (): void => giveUp(cancelledError());
    signal?.addEventListener('abort', onAbort, { once: true });
    if (timeoutMs !== undefined && Number.isFinite(timeoutMs)) {
      timer = setTimeout(() => {
        giveUp(
          options.timeoutError?.() ??
            new AppError('E_DECODE_FAILED', 'Decode timed out', { details: { reason: 'timeout' } }),
        );
      }, timeoutMs);
    }
    work.then(
      (value) => {
        if (finish()) resolve(value);
        else disposeLate?.(value);
      },
      (error: unknown) => {
        if (finish()) reject(asError(error));
      },
    );
  });
}

/** Counting semaphore with abortable waits (FIFO). */
export class Semaphore {
  private free: number;
  private readonly waiters: Array<() => void> = [];

  constructor(readonly limit: number) {
    this.free = Math.max(1, Math.floor(limit));
  }

  /** Slots in use (for tests/diagnostics). */
  get inUse(): number {
    return Math.max(1, Math.floor(this.limit)) - this.free;
  }

  /** Callers waiting for a slot (for tests/diagnostics). */
  get waiting(): number {
    return this.waiters.length;
  }

  /**
   * Waits for a slot; returns its release function (idempotent).
   *
   * @throws AppError `E_CANCELLED` when `signal` aborts while waiting
   */
  async acquire(signal?: AbortSignal): Promise<() => void> {
    throwIfAborted(signal);
    if (this.free > 0) {
      this.free--;
      return this.releaser();
    }
    await new Promise<void>((resolve, reject) => {
      const grant = (): void => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = (): void => {
        const i = this.waiters.indexOf(grant);
        if (i >= 0) this.waiters.splice(i, 1);
        reject(cancelledError());
      };
      this.waiters.push(grant);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    return this.releaser();
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next)
        next(); // hand the slot over directly
      else this.free++;
    };
  }
}

/**
 * Shared HEVC decoder slots of this thread (HEIC tiles and video posters, planning §3). The limit
 * is per JS realm: the orchestrator runs HEVC work in one thread (or passes its own semaphore).
 */
export const HEVC_DECODER_SLOTS = new Semaphore(MAX_HEVC_DECODERS);
