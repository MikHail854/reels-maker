/**
 * libheif-js (LGPL-3.0; loaded lazily as a separate, self-contained wasm chunk from our own origin —
 * allowed by reels-conventions §6; notice in packages/assets/LICENSES.md) for HEIC where the browser
 * cannot decode it (prd 3.2.4). Runs inside `heic.worker.ts`; kept separate so tests can drive it.
 *
 * libheif applies the item's `clap`/`irot`/`imir` itself (output is upright); EXIF Orientation is
 * never applied on top. libheif has no downscaled decode: the item is decoded at full size and
 * downscaled with `createImageBitmap` (T2).
 *
 * Memory (T2: 2.0–2.6 GB peak with 4 workers): the file bytes are dropped right after libheif copies
 * them into its heap, the RGBA buffer is wrapped by `ImageData` without a copy and released after
 * the downscale; the wasm heap only grows, so the pool recycles workers (`heic.ts`).
 */
import { AppError, MAX_PHOTO_PIXELS } from '@trip-pack/core';

import { downscaleFactor, scaledSize } from './orientation';

type DisplayTarget = { data: Uint8ClampedArray<ArrayBuffer>; width: number; height: number };

type HeifImageLike = {
  get_width(): number;
  get_height(): number;
  is_primary(): boolean;
  display(target: DisplayTarget, cb: (result: DisplayTarget | null) => void): void;
  free(): void;
};

type HeifDecoderLike = { decoder: unknown; decode(buf: Uint8Array): HeifImageLike[] };

/** The part of the libheif-js module we use. */
export type LibHeif = {
  HeifDecoder: new () => HeifDecoderLike;
  HeifImage: new (handle: unknown) => HeifImageLike;
  heif_context_free(ctx: unknown): void;
  heif_js_context_get_image_handle(ctx: unknown, id: number): unknown;
};

let libPromise: Promise<LibHeif> | null = null;

function isPromiseLike(v: unknown): v is PromiseLike<unknown> {
  return (
    typeof v === 'object' && v !== null && typeof (v as { then?: unknown }).then === 'function'
  );
}

async function instantiate(): Promise<LibHeif> {
  // Self-contained bundle (wasm inlined): one same-origin chunk, no extra fetch (COEP-safe).
  const mod = await import('libheif-js/libheif-wasm/libheif-bundle.mjs');
  let lib: unknown = mod.default();
  if (isPromiseLike(lib)) lib = await lib;
  const ready = (lib as { ready?: unknown }).ready;
  if (isPromiseLike(ready)) await ready;
  if (typeof (lib as { HeifDecoder?: unknown }).HeifDecoder !== 'function') {
    throw new AppError('E_INTERNAL', 'libheif module has no HeifDecoder');
  }
  return lib as LibHeif;
}

/** Loads libheif once per realm (lazy). A failed load is retried on the next call. */
export function loadLibheif(): Promise<LibHeif> {
  libPromise ??= instantiate().catch((e: unknown) => {
    libPromise = null;
    throw e;
  });
  return libPromise;
}

/** What to decode: the primary item, or the item `itemId` (e.g. the `thmb` item). */
export type LibheifTarget = {
  readonly itemId: number | null;
  /** Long side of the output (never upscaled). */
  readonly longSidePx: number;
};

/** Holder of the file bytes; {@link decodeWithLibheif} empties it once libheif has its copy. */
export type BytesHolder = { bytes: Uint8Array | null };

const OOM_PATTERN =
  /out of memory|memory\.grow|cannot enlarge memory|allocation failed|array buffer allocation/i;

/** True for an allocation failure (wasm heap / typed array). */
export function isAllocationFailure(cause: unknown): boolean {
  const text = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
  return cause instanceof RangeError || OOM_PATTERN.test(text);
}

/**
 * Per-photo decode error. An allocation failure inside this isolated, recycled worker is still a
 * per-item `E_DECODE_FAILED` with `details.reason = 'out_of_memory'` (prd §4: the item is excluded,
 * the run continues; the pool replaces the worker). `E_OUT_OF_MEMORY` stays for main-thread
 * allocation failures.
 */
function decodeError(message: string, cause?: unknown): AppError {
  if (cause instanceof AppError) return cause;
  if (cause !== undefined && isAllocationFailure(cause)) {
    return new AppError('E_DECODE_FAILED', 'libheif ran out of memory', {
      cause,
      details: { reason: 'out_of_memory' },
    });
  }
  return new AppError('E_DECODE_FAILED', message, cause === undefined ? {} : { cause });
}

async function display(img: HeifImageLike): Promise<DisplayTarget> {
  const width = img.get_width();
  const height = img.get_height();
  if (width <= 0 || height <= 0) throw decodeError('libheif: empty image');
  // Size from the container. A larger bitstream inside is contained by this worker: its wasm heap
  // limit and the pool timeout that terminates it (prd 3.26.1).
  if (width * height > MAX_PHOTO_PIXELS) {
    throw new AppError('E_DECODE_FAILED', 'libheif: image exceeds the pixel limit', {
      details: { reason: 'too_many_pixels' },
    });
  }
  let target: DisplayTarget;
  try {
    target = { data: new Uint8ClampedArray(width * height * 4), width, height };
  } catch (e) {
    throw decodeError('libheif: pixel buffer allocation failed', e);
  }
  return new Promise((resolve, reject) => {
    try {
      img.display(target, (r) => (r ? resolve(r) : reject(decodeError('libheif: decode failed'))));
    } catch (e) {
      reject(decodeError('libheif: decode failed', e));
    }
  });
}

function pickImage(
  lib: LibHeif,
  ctx: HeifDecoderLike,
  images: ReadonlyArray<HeifImageLike>,
  itemId: number | null,
): { image: HeifImageLike; owned: boolean } {
  if (itemId === null) {
    const image = images.find((i) => i.is_primary()) ?? images[0];
    if (!image) throw decodeError('libheif: no image in file');
    return { image, owned: false };
  }
  const handle = lib.heif_js_context_get_image_handle(ctx.decoder, itemId);
  if (!handle || typeof (handle as { code?: unknown }).code === 'number') {
    throw decodeError('libheif: item handle unavailable');
  }
  return { image: new lib.HeifImage(handle), owned: true };
}

/** Decoded RGBA pixels of the target item; libheif handles and context are freed before return. */
async function decodePixels(
  lib: LibHeif,
  holder: BytesHolder,
  itemId: number | null,
): Promise<DisplayTarget> {
  const ctx = new lib.HeifDecoder();
  let images: HeifImageLike[] = [];
  let extra: HeifImageLike | null = null;
  try {
    try {
      images = ctx.decode(holder.bytes ?? new Uint8Array(0)); // copies into the wasm heap; parses only
    } catch (e) {
      throw decodeError('libheif: parse failed', e);
    } finally {
      holder.bytes = null; // drop our copy of the file now (memory, T2)
    }
    if (images.length === 0) throw decodeError('libheif: not a decodable HEIF file');
    const picked = pickImage(lib, ctx, images, itemId);
    if (picked.owned) extra = picked.image;
    return await display(picked.image);
  } finally {
    extra?.free();
    for (const im of images) im.free();
    if (ctx.decoder) lib.heif_context_free(ctx.decoder);
  }
}

/**
 * Decodes a HEIF file with libheif → upright `ImageBitmap`, long side ≤ `target.longSidePx`.
 * Empties `holder` as soon as libheif has copied the bytes. The caller owns the returned bitmap.
 * libheif handles/context are freed before the downscale, so at most the RGBA buffer and the
 * bitmap are alive at once.
 *
 * @throws AppError `E_DECODE_FAILED` (unparseable file, missing item, decode error, allocation
 *   failure with `details.reason = 'out_of_memory'`)
 */
export async function decodeWithLibheif(
  lib: LibHeif,
  holder: BytesHolder,
  target: LibheifTarget,
): Promise<ImageBitmap> {
  const px = await decodePixels(lib, holder, target.itemId);
  const scale = downscaleFactor(px.width, px.height, target.longSidePx);
  const size = scaledSize(px.width, px.height, scale);
  const data = new ImageData(px.data, px.width, px.height); // wraps, no copy
  try {
    return await (scale < 1
      ? createImageBitmap(data, {
          resizeWidth: size.widthPx,
          resizeHeight: size.heightPx,
          resizeQuality: 'medium',
        })
      : createImageBitmap(data));
  } catch (e) {
    throw decodeError('libheif: bitmap creation failed', e);
  }
}
