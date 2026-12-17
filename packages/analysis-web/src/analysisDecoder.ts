/**
 * Decode side of {@link analyzeTrip} (prd 3.2.1–3.2.4): tier-1 / tier-2 photo images and video
 * posters via media-web, behind a small interface so the orchestration is testable without
 * real decoders.
 *
 * One {@link Semaphore} is shared by the HEIC WebCodecs path and the video posters: the HEVC
 * decoder limit is per JS realm and both run in this thread (T8 note, planning §3). The HEIC
 * decoder (libheif workers) is created lazily on the first HEIC file and terminated by
 * {@link AnalysisDecoder.dispose} (on cancel/reset too, prd 3.13).
 *
 * Ownership: every returned `ImageBitmap` belongs to the caller, who must close it.
 */
import type { PhotoItem, VideoItem } from '@trip-pack/core';
import {
  createHeicDecoder,
  decodeTier1,
  decodeTier2,
  type HeicDecoder,
  type HeicPath,
  MAX_HEVC_DECODERS,
  type PhotoSource,
  type PosterStats,
  Semaphore,
  type Tier1Result,
  videoPoster,
} from '@trip-pack/media-web';
import { AnalysisConcurrency } from './analysisConcurrency';

/** Where decoding ran (prd 3.25.1.5); `none` before the first decode. */
export type DecodeBackendKind = 'worker' | 'thread' | 'none';

/** Decoded images of one item; see {@link createAnalysisDecoder}. */
export interface AnalysisDecoder {
  /** Decode worker or main thread (prd 3.25.1.5); absent = in-thread decoder / test fake. */
  backendKind?(): DecodeBackendKind;
  /** Resolves when pending stats updates have arrived (decode worker, prd 3.25.1.3). */
  flush?(): Promise<void>;
  readonly concurrency?: AnalysisConcurrency['stats'];
  finished?(video: boolean, remaining: number): void;
  readonly posterStats?: PosterStats;
  readonly hevcQueue?: { waits: number; totalMs: number; maxMs: number; maxHeldMs: number };
  readonly heicPaths?: Readonly<Record<HeicPath, number>>;
  /**
   * Tier-1 image (≤ 256 px, prd 3.2.1); with `keepTier2` the 512 image is returned too when it
   * was decoded anyway (one decode for both tiers, T8 note).
   *
   * @throws AppError `E_DECODE_FAILED`, `E_OUT_OF_MEMORY`, `E_CANCELLED`
   */
  tier1(item: PhotoItem, file: File, keepTier2: boolean, signal: AbortSignal): Promise<Tier1Result>;
  /**
   * Tier-2 image, 512 px long side (prd 3.2.2).
   *
   * @throws AppError `E_DECODE_FAILED`, `E_OUT_OF_MEMORY`, `E_CANCELLED`
   */
  tier2(item: PhotoItem, file: File, signal: AbortSignal): Promise<ImageBitmap>;
  /**
   * Poster at 10% of the duration (prd 3.2.3); null when the codec is unsupported.
   *
   * @throws AppError `E_DECODE_FAILED` (failed twice), `E_OUT_OF_MEMORY`, `E_CANCELLED`
   */
  poster(item: VideoItem, file: File, signal: AbortSignal): Promise<ImageBitmap | null>;
  /** A second bitmap with the same pixels (one per consumer pool, T14 note). */
  clone(bitmap: ImageBitmap): Promise<ImageBitmap>;
  /** Terminates the HEIC decoder workers; pending decodes reject `E_CANCELLED`. Idempotent. */
  dispose(): void;
}

/** Options of {@link createAnalysisDecoder}. */
export type AnalysisDecoderOptions = {
  /** `createImageBitmap` decodes HEIC (media-web `FeatureFlags.heicNative`). */
  readonly heicNative: boolean;
};

function photoSource(item: PhotoItem, file: File): PhotoSource {
  return {
    file,
    format: item.format,
    // 0 = unknown size (ingest could not read it): the decoder reads the header instead.
    ...(item.width > 0 && item.height > 0 ? { widthPx: item.width, heightPx: item.height } : {}),
  };
}

/** Measure contention separately from time spent holding the shared hardware slots. */
class AnalysisSlots extends Semaphore {
  readonly stats = { waits: 0, totalMs: 0, maxMs: 0, maxHeldMs: 0 };
  readonly budget = new AnalysisConcurrency(this.limit, this.stats);
  private readonly serial = new Semaphore(1);
  override async acquire(signal?: AbortSignal): Promise<() => void> {
    const limited = this.budget.stats.current === 1;
    const blocked = this.inUse >= this.limit || (limited && this.serial.inUse > 0);
    const start = performance.now();
    const leave = limited ? await this.serial.acquire(signal) : undefined;
    let release: () => void;
    try {
      release = await super.acquire(signal);
    } catch (error) {
      leave?.();
      throw error;
    }
    const acquired = performance.now();
    if (blocked) {
      this.stats.waits++;
      this.stats.totalMs += acquired - start;
      this.stats.maxMs = Math.max(this.stats.maxMs, acquired - start);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.stats.maxHeldMs = Math.max(this.stats.maxHeldMs, performance.now() - acquired);
      release();
      leave?.();
    };
  }
}

/** Decoder over media-web with one shared HEVC semaphore and a lazy HEIC decoder. */
export function createAnalysisDecoder(options: AnalysisDecoderOptions): AnalysisDecoder {
  const slots = new AnalysisSlots(MAX_HEVC_DECODERS);
  const posterStats = {
    hevc: 0,
    unsupported: 0,
    retries: 0,
    timeouts: 0,
    failed: 0,
    maxDecodeMs: 0,
  };
  const heicPaths = { native: 0, webcodecs: 0, libheif: 0 };
  let heic: HeicDecoder | null = null;
  const heicFor = (item: PhotoItem): HeicDecoder | undefined => {
    if (item.format !== 'heic') return undefined;
    if (!heic) {
      const decoder = createHeicDecoder({ heicNative: options.heicNative, slots });
      heic = {
        ...decoder,
        async decode(...args) {
          const result = await decoder.decode(...args);
          heicPaths[result.path]++;
          return result;
        },
      };
    }
    return heic;
  };
  return {
    heicPaths,
    hevcQueue: slots.stats,
    concurrency: slots.budget.stats,
    finished: (video, remaining) => slots.budget.finished(video, remaining),
    posterStats,
    tier1: (item, file, keepTier2, signal) =>
      decodeTier1(photoSource(item, file), { signal, heic: heicFor(item), keepTier2 }),
    tier2: (item, file, signal) =>
      decodeTier2(photoSource(item, file), { signal, heic: heicFor(item) }),
    poster: (item, file, signal) =>
      videoPoster(file, {
        signal,
        slots,
        durationSec: item.durationSec,
        stats: posterStats,
        // A stalled first seek can occupy half the shared HEVC capacity.
        // Retry the identical timestamp on a fresh track with the full 20 s budget.
        firstAttemptMs: 4_000,
      }),
    clone: (bitmap) => createImageBitmap(bitmap),
    dispose: () => {
      heic?.dispose();
      heic = null;
    },
  };
}
