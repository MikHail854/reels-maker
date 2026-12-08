/**
 * Main-thread side of the metrics worker (prd 3.2.1, 3.2.2, 3.13): a {@link WorkerPool} of
 * `metrics.worker.ts` plus calls that transfer (not copy) the decoded image to a worker.
 */
import * as Comlink from 'comlink';

import type { Tier1Metrics, Tier2Metrics } from './metrics';
import type { MetricsInput, MetricsWorkerApi } from './metrics.worker';
import { WorkerPool, type WorkerPoolOptions } from './pool';

/** Options of {@link createMetricsPool}; the worker factory defaults to `metrics.worker.ts`. */
export type MetricsPoolOptions = Omit<WorkerPoolOptions, 'createWorker'> & {
  readonly createWorker?: (() => Worker) | undefined;
};

/** Metrics worker pool. */
export type MetricsPool = WorkerPool<MetricsWorkerApi>;

function defaultWorker(): Worker {
  return new Worker(new URL('./metrics.worker.ts', import.meta.url), { type: 'module' });
}

/** Creates the metrics worker pool, sized per prd 3.13 unless `size` is given. */
export function createMetricsPool(options: MetricsPoolOptions = {}): MetricsPool {
  return new WorkerPool<MetricsWorkerApi>({
    name: 'metrics worker',
    ...options,
    createWorker: options.createWorker ?? defaultWorker,
  });
}

function isBitmap(input: MetricsInput): input is ImageBitmap {
  return typeof ImageBitmap !== 'undefined' && input instanceof ImageBitmap;
}

/**
 * The input in transferable form: pixels that are a view into a larger buffer (or a
 * SharedArrayBuffer, which cannot be transferred) are copied into an exact-fit ArrayBuffer first.
 */
function transferable(input: MetricsInput): MetricsInput {
  if (isBitmap(input)) return Comlink.transfer(input, [input]);
  const { data } = input;
  const exact =
    data.buffer instanceof ArrayBuffer &&
    data.byteOffset === 0 &&
    data.byteLength === data.buffer.byteLength;
  const own = exact ? data : new Uint8ClampedArray(data);
  return Comlink.transfer({ ...input, data: own }, [own.buffer as ArrayBuffer]);
}

/** Closes a bitmap that was never transferred (a transferred one is already detached: no-op). */
function release(input: MetricsInput): void {
  if (isBitmap(input)) input.close();
}

/**
 * Tier-1 metrics (dHash, hist) of a tier-1 image, ≤ 256 px long side (prd 3.2.1).
 * Takes ownership of `input`: the bitmap is closed / the pixel buffer is detached on every path.
 *
 * @throws AppError `E_CANCELLED`, `E_INTERNAL` (see {@link WorkerPool.run})
 */
export async function measureTier1(
  pool: MetricsPool,
  input: MetricsInput,
  signal?: AbortSignal,
): Promise<Tier1Metrics> {
  try {
    return await pool.run((api) => api.tier1(transferable(input)), {
      signal,
    });
  } finally {
    release(input);
  }
}

/**
 * Tier-2 metrics (raw sharpness, sharpnessTileMax, exposure, colorfulness, tone) of the 512 px
 * image (prd 3.2.2, 3.15.1, 3.20.1).
 * Takes ownership of `input` like {@link measureTier1}.
 *
 * @throws AppError `E_CANCELLED`, `E_INTERNAL` (see {@link WorkerPool.run})
 */
export async function measureTier2(
  pool: MetricsPool,
  input: MetricsInput,
  signal?: AbortSignal,
): Promise<Tier2Metrics> {
  try {
    return await pool.run((api) => api.tier2(transferable(input)), {
      signal,
    });
  } finally {
    release(input);
  }
}
