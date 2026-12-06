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
  MAX_HEVC_DECODERS,
  type PhotoSource,
  Semaphore,
  type Tier1Result,
  videoPoster,
} from '@trip-pack/media-web';

/** Decoded images of one item; see {@link createAnalysisDecoder}. */
export interface AnalysisDecoder {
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

/** Decoder over media-web with one shared HEVC semaphore and a lazy HEIC decoder. */
export function createAnalysisDecoder(options: AnalysisDecoderOptions): AnalysisDecoder {
  const slots = new Semaphore(MAX_HEVC_DECODERS);
  let heic: HeicDecoder | null = null;
  const heicFor = (item: PhotoItem): HeicDecoder | undefined => {
    if (item.format !== 'heic') return undefined;
    heic ??= createHeicDecoder({ heicNative: options.heicNative, slots });
    return heic;
  };
  return {
    tier1: (item, file, keepTier2, signal) =>
      decodeTier1(photoSource(item, file), { signal, heic: heicFor(item), keepTier2 }),
    tier2: (item, file, signal) =>
      decodeTier2(photoSource(item, file), { signal, heic: heicFor(item) }),
    poster: (item, file, signal) =>
      videoPoster(file, { signal, slots, durationSec: item.durationSec }),
    clone: (bitmap) => createImageBitmap(bitmap),
    dispose: () => {
      heic?.dispose();
      heic = null;
    },
  };
}
