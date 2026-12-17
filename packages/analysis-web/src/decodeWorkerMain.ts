/**
 * Worker side of the decode worker (prd 3.25.1): the in-thread {@link createAnalysisDecoder} run
 * inside one dedicated module worker, so WebCodecs output callbacks (45 tiles per HEIC) no longer
 * wait on main-thread tasks. `decode.worker.ts` exposes {@link createDecodeWorkerApi} with Comlink;
 * the client is `decodeClient.ts`.
 *
 * Every call carries a numeric `callId` with its own `AbortController` (`abort(callId)`). Replies
 * are `{ ok, result | error, stats }`: bitmaps are transferred, AppErrors travel serialized and
 * every reply carries a stats snapshot (prd 3.25.1.3). A tier-1 HEIF-thumbnail hit with
 * `keepTier2` keeps its primary decode pending under the tier-1 `callId` until `decodePrimary`,
 * `dropPrimary` or `abort`; the client terminates the worker (and its libheif workers) instead of
 * calling into it at the end of a run (prd 3.25.1.2, 3.25.1.4).
 */
import {
  AppError,
  type PhotoItem,
  type SerializedAppError,
  serializeAppError,
  toAppError,
  type VideoItem,
} from '@trip-pack/core';
import type { HeicPath, PosterStats, Tier1Source } from '@trip-pack/media-web';
import * as Comlink from 'comlink';

import type { AnalysisConcurrency } from './analysisConcurrency';
import {
  type AnalysisDecoder,
  type AnalysisDecoderOptions,
  createAnalysisDecoder,
} from './analysisDecoder';

/** HEVC queue counters of the shared decoder slots. */
export type HevcQueueStats = { waits: number; totalMs: number; maxMs: number; maxHeldMs: number };

/** Performance-report stats of a decoder (prd 3.25.1.3); plain data, structured-cloneable. */
export type DecodeStats = {
  readonly heicPaths: Record<HeicPath, number>;
  readonly posterStats: PosterStats;
  readonly hevcQueue: HevcQueueStats;
  readonly concurrency: AnalysisConcurrency['stats'];
};

/** Reply of every decode call: the result or a serialized AppError, plus a stats snapshot. */
export type DecodeReply<T> =
  | { readonly ok: true; readonly result: T; readonly stats: DecodeStats }
  | { readonly ok: false; readonly error: SerializedAppError; readonly stats: DecodeStats };

/** Tier-1 result across the worker boundary: `decodePrimary` becomes a flag + worker call. */
export type WorkerTier1 = {
  readonly bitmap: ImageBitmap;
  readonly source: Tier1Source;
  readonly tier2: ImageBitmap | null;
  /** A primary decode is pending under the tier-1 `callId` (`decodePrimary` / `dropPrimary`). */
  readonly hasPrimary: boolean;
};

/** Safety cap of pending primaries; the oldest is dropped beyond it (normally ≤ 1 per slot). */
export const MAX_PENDING_PRIMARIES = 64;

/** Dependencies of {@link createDecodeWorkerApi} (tests inject a fake decoder). */
export type DecodeWorkerDeps = {
  readonly createDecoder?: (options: AnalysisDecoderOptions) => AnalysisDecoder;
};

/** All-zero stats (before the worker answered, or before the decoder exists). */
export function emptyDecodeStats(): DecodeStats {
  return {
    heicPaths: { native: 0, webcodecs: 0, libheif: 0 },
    posterStats: { hevc: 0, unsupported: 0, retries: 0, timeouts: 0, failed: 0, maxDecodeMs: 0 },
    hevcQueue: { waits: 0, totalMs: 0, maxMs: 0, maxHeldMs: 0 },
    concurrency: {
      initial: 0,
      current: 0,
      trials: 0,
      normalMs: 0,
      limitedMs: 0,
      singleFiles: 0,
      singleMs: 0,
      parallelFiles: 0,
      parallelMs: 0,
    },
  };
}

/** Copy of the decoder's live stats objects (prd 3.25.1.3). */
export function decodeStatsOf(decoder: AnalysisDecoder): DecodeStats {
  const empty = emptyDecodeStats();
  return {
    heicPaths: { ...empty.heicPaths, ...decoder.heicPaths },
    posterStats: { ...empty.posterStats, ...decoder.posterStats },
    hevcQueue: { ...empty.hevcQueue, ...decoder.hevcQueue },
    concurrency: { ...empty.concurrency, ...decoder.concurrency },
  };
}

function bitmapsOf(result: WorkerTier1): ImageBitmap[] {
  return result.tier2 ? [result.bitmap, result.tier2] : [result.bitmap];
}

/** Per-call abort controllers and pending primary decodes of the worker. */
class Calls {
  readonly controllers = new Map<number, AbortController>();
  readonly primaries = new Map<number, () => Promise<ImageBitmap>>();

  signal(callId: number): AbortSignal {
    let controller = this.controllers.get(callId);
    if (!controller) {
      controller = new AbortController();
      this.controllers.set(callId, controller);
    }
    return controller.signal;
  }

  /** Ends a call unless its primary is still pending (the primary reuses its signal). */
  settle(callId: number): void {
    if (!this.primaries.has(callId)) this.controllers.delete(callId);
  }

  keepPrimary(callId: number, primary: () => Promise<ImageBitmap>): void {
    this.primaries.set(callId, primary);
    for (const oldest of this.primaries.keys()) {
      if (this.primaries.size <= MAX_PENDING_PRIMARIES) break;
      this.drop(oldest);
    }
  }

  drop(callId: number): void {
    this.primaries.delete(callId);
    this.controllers.delete(callId);
  }

  abort(callId: number): void {
    this.controllers.get(callId)?.abort();
    this.drop(callId);
  }
}

/** Worker-side decode API (prd 3.25.1); see the module doc. */
export function createDecodeWorkerApi(deps: DecodeWorkerDeps = {}) {
  const create = deps.createDecoder ?? createAnalysisDecoder;
  const calls = new Calls();
  let decoder: AnalysisDecoder | null = null;
  const stats = (): DecodeStats => (decoder ? decodeStatsOf(decoder) : emptyDecodeStats());
  const live = (): AnalysisDecoder => {
    if (!decoder) throw new AppError('E_INTERNAL', 'Decode worker used before ready()');
    return decoder;
  };

  async function run<T>(
    callId: number,
    work: (signal: AbortSignal) => Promise<T>,
    transferables: (result: T) => Transferable[],
  ): Promise<DecodeReply<T>> {
    const signal = calls.signal(callId);
    try {
      const result = await work(signal);
      return Comlink.transfer({ ok: true, result, stats: stats() }, transferables(result));
    } catch (error) {
      const appError = toAppError(error, 'Decode worker call failed');
      return { ok: false, error: serializeAppError(appError), stats: stats() };
    } finally {
      calls.settle(callId);
    }
  }

  return {
    /** Creates the decoder (idempotent); the client's startup ping (prd 3.25.1.5). */
    ready(options: AnalysisDecoderOptions): true {
      decoder ??= create(options);
      return true;
    },

    /** Tier 1 (prd 3.2.1); a pending primary stays keyed by `callId` (prd 3.25.1.2). */
    tier1(
      callId: number,
      item: PhotoItem,
      file: File,
      keepTier2: boolean,
    ): Promise<DecodeReply<WorkerTier1>> {
      return run(
        callId,
        async (signal) => {
          const r = await live().tier1(item, file, keepTier2, signal);
          const keep = r.decodePrimary !== undefined && !signal.aborted;
          if (keep && r.decodePrimary) calls.keepPrimary(callId, r.decodePrimary);
          return { bitmap: r.bitmap, source: r.source, tier2: r.tier2, hasPrimary: keep };
        },
        bitmapsOf,
      );
    },

    /** The pending primary of tier-1 call `callId` (one decode for both tiers, T8 note). */
    decodePrimary(callId: number): Promise<DecodeReply<ImageBitmap>> {
      const primary = calls.primaries.get(callId);
      calls.primaries.delete(callId);
      if (!primary) {
        calls.settle(callId);
        const error = new AppError('E_INTERNAL', 'No pending primary decode for this call');
        return Promise.resolve({ ok: false, error: serializeAppError(error), stats: stats() });
      }
      return run(
        callId,
        () => primary(),
        (bitmap) => [bitmap],
      );
    },

    /** Forgets an unconsumed pending primary. */
    dropPrimary(callId: number): void {
      calls.drop(callId);
    },

    /** Tier 2, 512 px (prd 3.2.2). */
    tier2(callId: number, item: PhotoItem, file: File): Promise<DecodeReply<ImageBitmap>> {
      return run(
        callId,
        (signal) => live().tier2(item, file, signal),
        (bitmap) => [bitmap],
      );
    },

    /** Video poster (prd 3.2.3); null when the codec is unsupported. */
    poster(callId: number, item: VideoItem, file: File): Promise<DecodeReply<ImageBitmap | null>> {
      return run(
        callId,
        (signal) => live().poster(item, file, signal),
        (bitmap) => (bitmap ? [bitmap] : []),
      );
    },

    /** Aborts call `callId` and drops its pending primary (prd 3.25.1.4). */
    abort(callId: number): void {
      calls.abort(callId);
    },

    /** Adaptive HEVC concurrency input (prd 3.25.1.3); returns the updated stats. */
    finished(video: boolean, remaining: number): DecodeStats {
      decoder?.finished?.(video, remaining);
      return stats();
    },
  };
}

/** RPC surface of the decode worker. */
export type DecodeWorkerApi = ReturnType<typeof createDecodeWorkerApi>;
