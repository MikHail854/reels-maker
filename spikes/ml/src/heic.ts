/**
 * HEIC decode for the feature worker via libheif-js (LGPL-3.0, separately loaded wasm — allowed by
 * conventions §6). Ported from spikes/images/src/heic.ts (spikes never import each other).
 * Lazy-loaded once per worker; used only when createImageBitmap cannot decode HEIC (Chrome/Edge/
 * Firefox). libheif has no downscaled decode, so the primary is decoded at full size and then
 * downscaled; the HEIF thumbnail item (iPhone: 416×312 hvc1) is decoded on its own for tier 1.
 * libheif applies `irot`/`imir`, so every output is upright (never apply EXIF orientation again).
 */
type DisplayTarget = { data: Uint8ClampedArray<ArrayBuffer>; width: number; height: number };
type HeifImageLike = {
  get_width(): number;
  get_height(): number;
  is_primary(): boolean;
  display(target: DisplayTarget, cb: (result: DisplayTarget | null) => void): void;
  free(): void;
};
type HeifDecoderLike = { decoder: unknown; decode(buf: Uint8Array): HeifImageLike[] };
type LibHeif = {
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
  const mod = await import('libheif-js/libheif-wasm/libheif-bundle.mjs');
  let lib: unknown = mod.default();
  if (isPromiseLike(lib)) lib = await lib;
  const ready = (lib as { ready?: unknown }).ready;
  if (isPromiseLike(ready)) await ready;
  if (typeof (lib as { HeifDecoder?: unknown }).HeifDecoder !== 'function') {
    throw new Error('libheif module has no HeifDecoder');
  }
  return lib as LibHeif;
}

/** Lazily loads libheif once per worker. */
function loadLibheif(): Promise<LibHeif> {
  libPromise ??= instantiate();
  return libPromise;
}

function display(img: HeifImageLike): Promise<DisplayTarget> {
  const width = img.get_width();
  const height = img.get_height();
  const target = { data: new Uint8ClampedArray(width * height * 4), width, height };
  return new Promise((resolve, reject) => {
    img.display(target, (r) => (r ? resolve(r) : reject(new Error('libheif display failed'))));
  });
}

/** ImageData → bitmap with long side ≤ `longSidePx` (aspect kept). */
function toBitmap(px: DisplayTarget, longSidePx: number): Promise<ImageBitmap> {
  const data = new ImageData(px.data, px.width, px.height);
  const scale = Math.min(1, longSidePx / Math.max(px.width, px.height));
  if (scale >= 1) return createImageBitmap(data);
  return createImageBitmap(data, {
    resizeWidth: Math.max(1, Math.round(px.width * scale)),
    resizeHeight: Math.max(1, Math.round(px.height * scale)),
    resizeQuality: 'high',
  });
}

export type HeicDecode = {
  /** Primary image downscaled to ≤ `fullLongSidePx`, upright. Caller closes it. */
  full: ImageBitmap;
  /** Upright full-resolution size of the primary image. */
  widthPx: number;
  heightPx: number;
  /** Thumbnail item (≤ `thumbLongSidePx`, upright) when requested and decodable. Caller closes it. */
  thumb: ImageBitmap | null;
  thumbMs: number | null;
  fullMs: number;
};

/**
 * One container parse for both tiers: optional thumbnail item (tier 1, prd 3.2.1) and the
 * primary image (tier 2 at 512 px, prd 3.2.2). The caller takes ownership of both bitmaps.
 */
export async function decodeHeic(
  file: Blob,
  opts: { thumbItemId: number | null; thumbLongSidePx: number; fullLongSidePx: number },
): Promise<HeicDecode> {
  const lib = await loadLibheif();
  const buf = new Uint8Array(await file.arrayBuffer()); // photos only; never for videos (prd 3.13)
  const decoder = new lib.HeifDecoder();
  let images: HeifImageLike[] = [];
  let thumb: ImageBitmap | null = null;
  try {
    images = decoder.decode(buf); // container parse + handles, no pixel decode yet
    let thumbMs: number | null = null;
    if (opts.thumbItemId !== null) {
      const t0 = performance.now();
      thumb = await decodeItem(lib, decoder, opts.thumbItemId, opts.thumbLongSidePx);
      thumbMs = thumb ? performance.now() - t0 : null;
    }
    const t1 = performance.now();
    const primary = images.find((i) => i.is_primary()) ?? images[0];
    if (!primary) throw new Error('libheif: no image in file');
    const px = await display(primary);
    const full = await toBitmap(px, opts.fullLongSidePx);
    return {
      full,
      widthPx: px.width,
      heightPx: px.height,
      thumb,
      thumbMs,
      fullMs: performance.now() - t1,
    };
  } catch (e) {
    thumb?.close(); // never handed to the caller
    throw e;
  } finally {
    for (const img of images) img.free();
    if (decoder.decoder) lib.heif_context_free(decoder.decoder);
  }
}

async function decodeItem(
  lib: LibHeif,
  decoder: HeifDecoderLike,
  itemId: number,
  longSidePx: number,
): Promise<ImageBitmap | null> {
  const handle = lib.heif_js_context_get_image_handle(decoder.decoder, itemId);
  if (!handle || typeof (handle as { code?: unknown }).code === 'number') return null;
  const img = new lib.HeifImage(handle);
  try {
    return await toBitmap(await display(img), longSidePx);
  } catch {
    return null; // a broken thumbnail falls back to the primary (tier 1 from tier 2)
  } finally {
    img.free();
  }
}
