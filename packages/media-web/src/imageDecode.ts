/**
 * Photo decode for analysis (prd 3.2.1, 3.2.2, 3.2.4, 3.2.5):
 * - **Tier 1** (≤ {@link TIER1_MAX_LONG_SIDE_PX} long side): the embedded EXIF thumbnail (JPEG) or
 *   HEIF `thmb` item (HEIC) when its long side is ≥ 160 px and its aspect matches the photo;
 *   otherwise the photo is decoded once at tier-2 size and tier 1 is derived from it (`from512`) —
 *   a resized `createImageBitmap` is not cheaper than 512 in Chromium (T2), so one decode serves
 *   both tiers (pass `keepTier2` to receive the 512 image too).
 * - **Tier 2**: 512 px long side.
 * Orientation is applied exactly once: `createImageBitmap(..., { imageOrientation: 'from-image' })`
 * for JPEG/PNG/WebP (the browser applies EXIF), our own transform for EXIF thumbnails (they carry no
 * EXIF; the main image's Orientation 2–8 applies), HEIF transforms for HEIC (`heic.ts`).
 * Photo HDR gain maps are ignored: browsers and libheif decode the SDR base image (prd 3.2.5).
 *
 * Ownership: the caller owns every returned `ImageBitmap` and must close it. Intermediate bitmaps
 * are closed on every path (success, error, abort).
 */
import { AppError, isAppError, type PhotoFormat } from '@trip-pack/core';

import { guard, throwIfAborted } from './async';
import {
  MAX_EXIF_THUMB_PIXELS,
  RASTER_DECODE_TIMEOUT_MS,
  THUMB_ASPECT_TOLERANCE,
  THUMB_MIN_LONG_SIDE_PX,
  TIER1_MAX_LONG_SIDE_PX,
  TIER2_LONG_SIDE_PX,
} from './decodeConstants';
import { exifrThumbnail } from './exifr';
import type { HeicDecoder } from './heic';
import type { HeifMeta } from './heifMeta';
import { orientedSize, readCheckedHeifMeta, readPhotoSize, sniffPhotoFormat } from './imageSize';
import { downscaleFactor, drawOriented, exifOrientationPlan, scaledSize } from './orientation';
import { readPhotoMeta } from './photoMeta';
import { assertPhotoPixels, largeDecodeSlot } from './pixelLimit';

/** A photo to decode. */
export type PhotoSource = {
  readonly file: Blob;
  readonly format: PhotoFormat;
  /** Upright size (`MediaItem.width/height`); read from the header when absent or 0. */
  readonly widthPx?: number;
  readonly heightPx?: number;
  /** EXIF Orientation 1–8 (JPEG/PNG/WebP); read with exifr when absent. Ignored for HEIC. */
  readonly orientation?: number;
};

/** Where the tier-1 image came from. */
export type Tier1Source = 'exifThumb' | 'heifThumb' | 'from512';

/** Tier-1 image (+ the tier-2 image when it was decoded anyway and `keepTier2` was set). */
export type Tier1Result = {
  readonly bitmap: ImageBitmap;
  readonly source: Tier1Source;
  /** The 512 image when `source === 'from512'` and `keepTier2` was set; else null. */
  readonly tier2: ImageBitmap | null;
  /** Decode the primary with the same checked HEIF metadata after a thumbnail hit. */
  readonly decodePrimary?: () => Promise<ImageBitmap>;
};

/** Options of the decode functions. */
export type ImageDecodeOptions = {
  readonly signal?: AbortSignal | undefined;
  /** HEIC decoder service; required for HEIC sources. */
  readonly heic?: HeicDecoder | undefined;
  /** Tier-1 long side (default {@link TIER1_MAX_LONG_SIDE_PX}; T3 may change it). */
  readonly tier1LongSidePx?: number | undefined;
  /** Tier-2 long side (default {@link TIER2_LONG_SIDE_PX}). */
  readonly tier2LongSidePx?: number | undefined;
  /** Return the 512 image from a `from512` tier 1 instead of closing it. */
  readonly keepTier2?: boolean | undefined;
};

type Size = { readonly widthPx: number; readonly heightPx: number };

const OOM_PATTERN = /out of memory|allocation failed/i;

/** Maps a browser decode failure to an AppError (`E_DECODE_FAILED` / `E_OUT_OF_MEMORY`). */
function decodeError(e: unknown): AppError {
  if (isAppError(e)) return e;
  const text = e instanceof Error ? e.message : String(e);
  if (OOM_PATTERN.test(text))
    return new AppError('E_OUT_OF_MEMORY', 'Out of memory while decoding', { cause: e });
  return new AppError('E_DECODE_FAILED', 'Image could not be decoded', { cause: e });
}

/** Closes `bitmap` and throws `E_CANCELLED` when `signal` is aborted. */
function keepUnlessAborted(bitmap: ImageBitmap, signal: AbortSignal | undefined): ImageBitmap {
  if (signal?.aborted === true) {
    bitmap.close();
    throwIfAborted(signal);
  }
  return bitmap;
}

/** EXIF orientation of the source, read (once) only when a caller needs it. */
function lazyOrientation(src: PhotoSource): () => Promise<number> {
  let cached: Promise<number> | null = null;
  return () => {
    if (src.orientation !== undefined) return Promise.resolve(src.orientation);
    cached ??= readPhotoMeta(src.file).then((m) => m.orientation);
    return cached;
  };
}

/** Upright size: the given one, else header size + orientation (read only in that case). */
async function uprightSize(src: PhotoSource, orientation: () => Promise<number>): Promise<Size> {
  if (src.widthPx && src.heightPx) return { widthPx: src.widthPx, heightPx: src.heightPx };
  return orientedSize(await readPhotoSize(src.file, src.format), await orientation());
}

/** Decodes a JPEG/PNG/WebP with EXIF orientation applied by the browser, long side ≤ `longSidePx`. */
async function decodeRaster(
  file: Blob,
  upright: Size,
  longSidePx: number,
  signal: AbortSignal | undefined,
): Promise<ImageBitmap> {
  assertPhotoPixels(upright);
  const release = await largeDecodeSlot(upright, signal);
  const target = scaledSize(
    upright.widthPx,
    upright.heightPx,
    downscaleFactor(upright.widthPx, upright.heightPx, longSidePx),
  );
  try {
    // resizeWidth/Height refer to the oriented output (T2).
    const decoding = createImageBitmap(file, {
      resizeWidth: target.widthPx,
      resizeHeight: target.heightPx,
      resizeQuality: 'medium',
      imageOrientation: 'from-image',
    });
    return await guard(decoding, {
      timeoutMs: RASTER_DECODE_TIMEOUT_MS, // prd 3.26.3
      disposeLate: (bitmap) => bitmap.close(),
    });
  } catch (e) {
    throw decodeError(e);
  } finally {
    release();
  }
}

/** Downscales a bitmap to ≤ `longSidePx` (a new bitmap; the input stays open). */
export async function downscaleBitmap(
  bitmap: ImageBitmap,
  longSidePx: number,
): Promise<ImageBitmap> {
  const target = scaledSize(
    bitmap.width,
    bitmap.height,
    downscaleFactor(bitmap.width, bitmap.height, longSidePx),
  );
  try {
    return await createImageBitmap(bitmap, {
      resizeWidth: target.widthPx,
      resizeHeight: target.heightPx,
      resizeQuality: 'medium',
    });
  } catch (e) {
    throw decodeError(e);
  }
}

function aspectMatches(a: Size, b: Size): boolean {
  const ra = a.widthPx / a.heightPx;
  const rb = b.widthPx / b.heightPx;
  return Math.abs(ra - rb) / rb <= THUMB_ASPECT_TOLERANCE;
}

/**
 * EXIF (IFD1) thumbnail with the main image's Orientation applied, long side ≤ `maxLongSidePx`;
 * null when absent, smaller than 160 px, of another aspect (letterboxed) or undecodable.
 */
export async function decodeExifThumbnail(
  file: Blob,
  orientation: number | (() => Promise<number>),
  upright: Size,
  maxLongSidePx: number,
  minLongSidePx: number = THUMB_MIN_LONG_SIDE_PX,
): Promise<ImageBitmap | null> {
  const bytes = await exifrThumbnail(file).catch(() => undefined);
  if (!bytes || bytes.length === 0) return null;
  const thumb = new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' });
  let raw: ImageBitmap;
  try {
    // A few KB can declare 65535 × 65535 px: read the size before the browser allocates it.
    if ((await sniffPhotoFormat(thumb)) !== 'jpeg') return null;
    const declared = await readPhotoSize(thumb, 'jpeg');
    if (declared.widthPx * declared.heightPx > MAX_EXIF_THUMB_PIXELS) return null; // prd 3.26.1
    raw = await createImageBitmap(thumb);
  } catch {
    return null; // a broken thumbnail never fails the photo: fall back to a decode
  }
  try {
    // The thumbnail has no EXIF of its own, so the browser never rotated it (T2 real set).
    const o = typeof orientation === 'number' ? orientation : await orientation();
    const plan = exifOrientationPlan(o, raw.width, raw.height);
    if (Math.max(plan.widthPx, plan.heightPx) < minLongSidePx) return null;
    if (!aspectMatches(plan, upright)) return null;
    const scale = downscaleFactor(plan.widthPx, plan.heightPx, maxLongSidePx);
    const canvas = drawOriented(raw, plan, 1, scale);
    return canvas.transferToImageBitmap();
  } finally {
    raw.close();
  }
}

function requireHeic(options: ImageDecodeOptions): HeicDecoder {
  if (!options.heic) throw new AppError('E_INTERNAL', 'HEIC source without a HEIC decoder');
  return options.heic;
}

/**
 * Tier-2 image (prd 3.2.2): long side 512 px (never upscaled), upright.
 *
 * @throws AppError `E_DECODE_FAILED` (broken file), `E_OUT_OF_MEMORY`, `E_CANCELLED`
 */
export function decodeTier2(
  src: PhotoSource,
  options: ImageDecodeOptions = {},
): Promise<ImageBitmap> {
  return tier2With(src, options, null);
}

/** Tier 2 with an already parsed HEIF `meta` (parse once per file). */
async function tier2With(
  src: PhotoSource,
  options: ImageDecodeOptions,
  parsed: HeifMeta | null,
): Promise<ImageBitmap> {
  const longSide = options.tier2LongSidePx ?? TIER2_LONG_SIDE_PX;
  throwIfAborted(options.signal);
  if (src.format === 'heic') {
    const heic = requireHeic(options);
    const meta = parsed ?? (await readCheckedHeifMeta(src.file));
    const { bitmap } = await heic.decode(src.file, longSide, { signal: options.signal, meta });
    return keepUnlessAborted(bitmap, options.signal);
  }
  const size = await uprightSize(src, lazyOrientation(src));
  throwIfAborted(options.signal);
  return keepUnlessAborted(
    await decodeRaster(src.file, size, longSide, options.signal),
    options.signal,
  );
}

async function fromTier2(
  src: PhotoSource,
  options: ImageDecodeOptions,
  tier1LongSide: number,
  meta: HeifMeta | null = null,
): Promise<Tier1Result> {
  const tier2 = await tier2With(src, options, meta);
  try {
    const bitmap = keepUnlessAborted(await downscaleBitmap(tier2, tier1LongSide), options.signal);
    if (options.keepTier2 === true) return { bitmap, source: 'from512', tier2 };
    tier2.close();
    return { bitmap, source: 'from512', tier2: null };
  } catch (e) {
    tier2.close();
    throw e;
  }
}

/**
 * Tier-1 image (prd 3.2.1): embedded thumbnail ≥ 160 px if usable, else derived from one 512 decode.
 *
 * @throws AppError `E_DECODE_FAILED` (broken file), `E_OUT_OF_MEMORY`, `E_CANCELLED`
 */
export async function decodeTier1(
  src: PhotoSource,
  options: ImageDecodeOptions = {},
): Promise<Tier1Result> {
  const tier1LongSide = options.tier1LongSidePx ?? TIER1_MAX_LONG_SIDE_PX;
  throwIfAborted(options.signal);
  if (src.format === 'heic') {
    const heic = requireHeic(options);
    const meta = await readCheckedHeifMeta(src.file);
    const thumb = await heic
      .decodeThumbnail(src.file, tier1LongSide, { signal: options.signal, meta })
      .catch((e: unknown) => {
        if (isAppError(e) && (e.code === 'E_CANCELLED' || e.code === 'E_OUT_OF_MEMORY')) throw e;
        return null; // a broken thumbnail item → decode the primary image
      });
    if (thumb)
      return {
        bitmap: keepUnlessAborted(thumb, options.signal),
        source: 'heifThumb',
        tier2: null,
        ...(options.keepTier2 ? { decodePrimary: () => tier2With(src, options, meta) } : {}),
      };
    return fromTier2(src, options, tier1LongSide, meta);
  }
  if (src.format === 'jpeg') {
    const orientation = lazyOrientation(src);
    const size = await uprightSize(src, orientation);
    const thumb = await decodeExifThumbnail(src.file, orientation, size, tier1LongSide);
    if (thumb)
      return { bitmap: keepUnlessAborted(thumb, options.signal), source: 'exifThumb', tier2: null };
    return fromTier2({ ...src, ...size }, options, tier1LongSide);
  }
  return fromTier2(src, options, tier1LongSide);
}
