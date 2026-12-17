/**
 * HEIC decoder service (prd 3.2.1, 3.2.2, 3.2.4; planning §3):
 * - primary image (tier 2 / fallback tier 1): native `createImageBitmap` where the browser decodes
 *   HEIC (capability probe with the embedded sample, never UA sniffing) → else WebCodecs HEVC tiles
 *   when the startup probe passes → else libheif in a worker. A failing native/WebCodecs decode
 *   falls back to libheif; a libheif failure is the item's `E_DECODE_FAILED` (run continues).
 * - tier-1 thumbnail: the largest HEIF `thmb` item with long side ≥ 160 px, decoded by libheif
 *   (≈ 20 ms vs ≈ 0.9 s for a full decode, T2).
 * Orientation comes from the HEIF transform properties only (libheif / native / our WebCodecs
 * transform); EXIF Orientation is never applied on top (prd 2.2). Gain maps are ignored: the
 * primary SDR item is decoded (prd 3.2.5).
 *
 * Ownership: every returned `ImageBitmap` belongs to the caller, who must close it.
 */
import { isAppError } from '@trip-pack/core';

import { guard, type Semaphore, throwIfAborted } from './async';
import {
  RASTER_DECODE_TIMEOUT_MS,
  THUMB_ASPECT_TOLERANCE,
  THUMB_MIN_LONG_SIDE_PX,
} from './decodeConstants';
import { type HeifMeta, readHeifMeta, thumbnailItems } from './heifMeta';
import { heicSampleBlob } from './heicSample';
import { heifDisplaySize } from './heifSize';
import { decodeHeifWithWebCodecs, type DownscaleQuality } from './heifWebCodecs';
import type { VideoDecoderClass } from './hevcDecode';
import { readCheckedHeifMeta } from './imageSize';
import { LibheifPool, type LibheifPoolOptions } from './libheifPool';
import { context2d, downscaleFactor, scaledSize } from './orientation';
import { largeDecodeSlot } from './pixelLimit';

/** `createImageBitmap(source, options)` (the overload used by the native path). */
export type CreateBitmap = (
  image: ImageBitmapSource,
  options?: ImageBitmapOptions,
) => Promise<ImageBitmap>;

/** Decode path used for a primary image. */
export type HeicPath = 'native' | 'webcodecs' | 'libheif';

/** Options of {@link createHeicDecoder}. */
export type HeicDecoderOptions = LibheifPoolOptions & {
  /** `createImageBitmap` decodes HEIC (`FeatureFlags.heicNative`). */
  readonly heicNative: boolean;
  /**
   * Use WebCodecs HEVC for primary images. Default: probed once, lazily, by decoding the embedded
   * sample ({@link probeHeicWebCodecs}).
   */
  readonly webCodecs?: boolean;
  /** Per-file timeout of the WebCodecs path. */
  readonly webCodecsTimeoutMs?: number;
  readonly Decoder?: VideoDecoderClass;
  /** HEVC decoder slots shared with posters. */
  readonly slots?: Semaphore;
  /** Injectable `createImageBitmap` of the native path (tests). */
  readonly createImageBitmap?: CreateBitmap;
};

/** Per-call options. */
export type HeicCallOptions = {
  readonly signal?: AbortSignal | undefined;
  /** Parsed `meta` of the file (parse once per file and pass it along). */
  readonly meta?: HeifMeta | undefined;
  /** Downscale filter of `decode` (native and WebCodecs paths; libheif never aliases). */
  readonly quality?: DownscaleQuality | undefined;
};

/** Decoded primary image with the path that produced it. */
export type HeicDecoded = { readonly bitmap: ImageBitmap; readonly path: HeicPath };

/** HEIC decoder service; create one per run and `dispose()` it on reset/cancel. */
export interface HeicDecoder {
  /**
   * Primary image, upright, long side ≤ `longSidePx` (never upscaled).
   *
   * @throws AppError `E_DECODE_FAILED`, `E_OUT_OF_MEMORY`, `E_CANCELLED`
   */
  decode(file: Blob, longSidePx: number, options?: HeicCallOptions): Promise<HeicDecoded>;
  /**
   * Largest `thmb` item whose long side is ≥ `minLongSidePx` and whose aspect matches the primary
   * image, upright, long side ≤ `maxLongSidePx`; null when there is none.
   *
   * @throws AppError `E_DECODE_FAILED`, `E_OUT_OF_MEMORY`, `E_CANCELLED`
   */
  decodeThumbnail(
    file: Blob,
    maxLongSidePx: number,
    options?: HeicCallOptions & { readonly minLongSidePx?: number },
  ): Promise<ImageBitmap | null>;
  /** Terminates the libheif workers and rejects pending decodes (`E_CANCELLED`). Idempotent. */
  dispose(): void;
}

/** True when the sample's top-left pixel is red (the sample is red / green / blue / white). */
function looksLikeSample(bitmap: ImageBitmap): boolean {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = context2d(canvas);
  ctx.drawImage(bitmap, 0, 0);
  const [r = 0, g = 0, b = 0] = ctx.getImageData(2, 2, 1, 1).data;
  return r > 180 && g < 90 && b < 90;
}

/**
 * Startup probe of the WebCodecs HEIC path: decodes the embedded HEIC sample with WebCodecs and
 * checks a pixel. Never throws.
 */
export async function probeHeicWebCodecs(
  options: {
    readonly Decoder?: VideoDecoderClass | undefined;
    readonly slots?: Semaphore | undefined;
  } = {},
): Promise<boolean> {
  if (typeof (options.Decoder ?? globalThis.VideoDecoder) !== 'function') return false;
  try {
    const sample = heicSampleBlob();
    const meta = await readHeifMeta(sample);
    const bitmap = await decodeHeifWithWebCodecs(sample, meta, 64, options);
    try {
      return looksLikeSample(bitmap);
    } finally {
      bitmap.close();
    }
  } catch {
    return false;
  }
}

async function decodeNative(
  create: CreateBitmap,
  file: Blob,
  meta: HeifMeta,
  longSidePx: number,
  quality: DownscaleQuality = 'fast',
): Promise<ImageBitmap> {
  const size = heifDisplaySize(meta);
  const target = scaledSize(
    size.widthPx,
    size.heightPx,
    downscaleFactor(size.widthPx, size.heightPx, longSidePx),
  );
  // The browser applies the HEIF transforms; resize refers to the upright output (T2).
  const decoding = create(file, {
    resizeWidth: target.widthPx,
    resizeHeight: target.heightPx,
    resizeQuality: quality === 'high' ? 'high' : 'medium',
    imageOrientation: 'from-image',
  });
  return guard(decoding, {
    timeoutMs: RASTER_DECODE_TIMEOUT_MS, // prd 3.26.3; then libheif is tried
    disposeLate: (bitmap) => bitmap.close(),
  });
}

function aspectMatches(a: { widthPx: number; heightPx: number }, b: typeof a): boolean {
  const ra = a.widthPx / a.heightPx;
  const rb = b.widthPx / b.heightPx;
  return Math.abs(ra - rb) / rb <= THUMB_ASPECT_TOLERANCE;
}

/** Largest usable thumbnail item id, or null. */
export function pickHeifThumbnail(meta: HeifMeta, minLongSidePx: number): number | null {
  const primary = heifDisplaySize(meta);
  let best: { id: number; long: number } | null = null;
  for (const item of thumbnailItems(meta)) {
    let size;
    try {
      size = heifDisplaySize(meta, item.id);
    } catch {
      continue; // a broken thumbnail never fails the photo
    }
    const long = Math.max(size.widthPx, size.heightPx);
    if (long < minLongSidePx || !aspectMatches(size, primary)) continue;
    if (!best || long > best.long) best = { id: item.id, long };
  }
  return best?.id ?? null;
}

/** Creates the HEIC decoder service (prd 3.2.4). */
export function createHeicDecoder(options: HeicDecoderOptions): HeicDecoder {
  const pool = new LibheifPool(options);
  const create: CreateBitmap =
    options.createImageBitmap ?? ((image, o) => createImageBitmap(image, o));
  const codecOptions = { Decoder: options.Decoder, slots: options.slots };
  let webCodecs: Promise<boolean> | null =
    options.webCodecs === undefined ? null : Promise.resolve(options.webCodecs);
  const useWebCodecs = (): Promise<boolean> => (webCodecs ??= probeHeicWebCodecs(codecOptions));

  const metaOf = async (file: Blob, call: HeicCallOptions): Promise<HeifMeta> => {
    if (call.meta) return call.meta;
    return readCheckedHeifMeta(file);
  };

  /** Runs a fast path; any failure except cancel falls through to libheif (T2 review). */
  const attempt = async (
    run: () => Promise<ImageBitmap>,
    signal?: AbortSignal,
  ): Promise<ImageBitmap | null> => {
    try {
      return await run();
    } catch (e) {
      if (isAppError(e) && e.code === 'E_CANCELLED') throw e;
      throwIfAborted(signal);
      return null;
    }
  };

  return {
    async decode(file, longSidePx, call = {}) {
      throwIfAborted(call.signal);
      const meta = await metaOf(file, call);
      const release = await largeDecodeSlot(heifDisplaySize(meta), call.signal); // prd 3.26.1
      try {
        if (options.heicNative) {
          const bitmap = await attempt(
            () => decodeNative(create, file, meta, longSidePx, call.quality),
            call.signal,
          );
          if (bitmap) return { bitmap, path: 'native' };
        } else if (await useWebCodecs()) {
          const bitmap = await attempt(
            () =>
              decodeHeifWithWebCodecs(file, meta, longSidePx, {
                ...codecOptions,
                signal: call.signal,
                quality: call.quality,
                timeoutMs: options.webCodecsTimeoutMs,
              }),
            call.signal,
          );
          if (bitmap) return { bitmap, path: 'webcodecs' };
        }
        throwIfAborted(call.signal);
        return { bitmap: await pool.decode(file, null, longSidePx, call.signal), path: 'libheif' };
      } finally {
        release();
      }
    },

    async decodeThumbnail(file, maxLongSidePx, call = {}) {
      throwIfAborted(call.signal);
      const meta = await metaOf(file, call);
      const id = pickHeifThumbnail(meta, call.minLongSidePx ?? THUMB_MIN_LONG_SIDE_PX);
      if (id === null) return null;
      return pool.decode(file, id, maxLongSidePx, call.signal);
    },

    dispose() {
      pool.dispose();
    },
  };
}
