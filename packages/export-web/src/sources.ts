import { AppError, type MediaItem, type Slide } from '@trip-pack/core';
import { type OutputSize, requiredSourceSizePx } from '@trip-pack/render-web';

import { cancelledError, throwIfAborted } from './errors';

/** Original of a plan item, as picked (media-web ingest `files` + `MediaItem`). Read-only. */
export type ExportSource = {
  readonly file: File;
  readonly kind: MediaItem['kind'];
  /** Width in px after EXIF orientation / container rotation (`MediaItem.width`). */
  readonly widthPx: number;
  /** Height in px after EXIF orientation / container rotation (`MediaItem.height`). */
  readonly heightPx: number;
};

/** Item id → original. Must contain every item the exported plan references. */
export type ExportSources = ReadonlyMap<string, ExportSource>;

/**
 * Decodes an item's original as an oriented `ImageBitmap` of (about) `targetPx` — never upscaled;
 * the caller (export) takes ownership and closes it. Must reject with `E_CANCELLED` or close the
 * bitmap when `signal` aborts.
 *
 * The default ({@link createBrowserDecodeSource}) handles browser-native formats only; Task 19
 * wires the HEIC-capable decoder of media-web here.
 */
export type DecodeSource = (
  itemId: string,
  targetPx: OutputSize,
  signal: AbortSignal,
) => Promise<ImageBitmap>;

/** Builds {@link ExportSources} from ingest output (`items` + `files` of media-web `ingest`). */
export function exportSourcesFrom(
  items: ReadonlyArray<MediaItem>,
  files: ReadonlyMap<string, File>,
): Map<string, ExportSource> {
  const out = new Map<string, ExportSource>();
  for (const item of items) {
    const file = files.get(item.id);
    if (file !== undefined) {
      out.set(item.id, { file, kind: item.kind, widthPx: item.width, heightPx: item.height });
    }
  }
  return out;
}

/** Absorbs floating-point noise before rounding up. */
const SIZE_EPSILON_PX = 1e-6;

/**
 * Size (px) to decode an oriented `sourceW`×`sourceH` source at so `slide` renders at `size` without
 * upscaling (render-web {@link requiredSourceSizePx}): uniform scale `r = required / source` per
 * axis, `crop` → `min(1, max(rW, rH))`, `fit` → `min(1, min(rW, rH))` (planning §3: decode at the
 * required size, no full-resolution HEIC/12 MP bitmaps). Export passes the per-slide size of
 * render-web `exportSizeFor` (prd 3.17.1 / 3.22.3: decode size follows the output size), preview
 * its small size (render-web `previewSizeFor`).
 */
export function decodeSizePx(
  slide: Slide,
  sourceW: number,
  sourceH: number,
  size: OutputSize,
): OutputSize {
  const required = requiredSourceSizePx(slide, size);
  const rW = required.widthPx / sourceW;
  const rH = required.heightPx / sourceH;
  const scale = Math.min(1, slide.mode === 'crop' ? Math.max(rW, rH) : Math.min(rW, rH));
  if (scale >= 1) return { widthPx: sourceW, heightPx: sourceH };
  const scaled = (px: number): number => Math.max(1, Math.ceil(px * scale - SIZE_EPSILON_PX));
  return { widthPx: scaled(sourceW), heightPx: scaled(sourceH) };
}

/**
 * `createImageBitmap` resize option for a downscale of `source` to `target`: only the binding axis
 * (the one with the larger scale, so neither axis undershoots), the browser derives the other one
 * from the oriented aspect ratio — a rounding mismatch can never distort the image. Ties pick the
 * width. `{}` when the binding scale is ≥ 1: one axis already needs the full source size, so any
 * downscale would undershoot it.
 */
export function resizeOption(
  source: Pick<ExportSource, 'widthPx' | 'heightPx'>,
  target: OutputSize,
): { readonly resizeWidth: number } | { readonly resizeHeight: number } | Record<string, never> {
  const rW = target.widthPx / source.widthPx;
  const rH = target.heightPx / source.heightPx;
  if (Math.max(rW, rH) >= 1) return {};
  return rW >= rH ? { resizeWidth: target.widthPx } : { resizeHeight: target.heightPx };
}

/**
 * Default {@link DecodeSource}: `createImageBitmap(file)` with the EXIF orientation applied once
 * (`imageOrientation: 'from-image'`) and a downscale to `targetPx` (oriented size; one axis given, see {@link resizeOption}). Works for the
 * formats the browser decodes natively (JPEG, PNG, WebP; HEIC only in Safari).
 *
 * @throws AppError `E_DECODE_FAILED` (`details.itemId`) when the browser cannot decode the file,
 *   `E_INTERNAL` for an item missing from `sources`, `E_CANCELLED` on abort
 */
export function createBrowserDecodeSource(sources: ExportSources): DecodeSource {
  return async (itemId, targetPx, signal) => {
    throwIfAborted(signal);
    const source = sources.get(itemId);
    if (source === undefined) {
      throw new AppError('E_INTERNAL', 'Export source missing', { details: { itemId } });
    }
    const resize = resizeOption(source, targetPx);
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(source.file, {
        imageOrientation: 'from-image',
        resizeQuality: 'high',
        ...resize,
      });
    } catch (error) {
      throw new AppError('E_DECODE_FAILED', 'Slide source decode failed', {
        details: { itemId },
        cause: error,
      });
    }
    if (signal.aborted) {
      bitmap.close();
      throw cancelledError();
    }
    return bitmap;
  };
}
