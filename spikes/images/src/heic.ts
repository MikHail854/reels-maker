/**
 * libheif-js (LGPL-3.0, loaded lazily as a separate wasm module — allowed by conventions §6)
 * wrapper used inside workers (prd 3.2.4). The JS API (and libheif's C decoding options) has no
 * downscaled decode: the primary image is always decoded at full size and downscaled afterwards
 * via createImageBitmap(ImageData, resize). The thumbnail item can be decoded on its own.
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
  heif_get_version(): string;
};

let libPromise: Promise<LibHeif> | null = null;
let lastLoadMs: number | null = null;

function isPromiseLike(v: unknown): v is PromiseLike<unknown> {
  return (
    typeof v === 'object' && v !== null && typeof (v as { then?: unknown }).then === 'function'
  );
}

async function instantiate(): Promise<LibHeif> {
  const t0 = performance.now();
  const mod = await import('libheif-js/libheif-wasm/libheif-bundle.mjs');
  let lib: unknown = mod.default();
  if (isPromiseLike(lib)) lib = await lib;
  const ready = (lib as { ready?: unknown }).ready;
  if (isPromiseLike(ready)) await ready;
  if (typeof (lib as { HeifDecoder?: unknown }).HeifDecoder !== 'function') {
    throw new Error('libheif module has no HeifDecoder');
  }
  lastLoadMs = performance.now() - t0;
  return lib as LibHeif;
}

/** Lazily loads libheif once per worker. Returns the module and the one-off load time. */
export async function loadLibheif(): Promise<{
  lib: LibHeif;
  loadMs: number | null;
  version: string;
}> {
  libPromise ??= instantiate();
  const lib = await libPromise;
  const loadMs = lastLoadMs;
  lastLoadMs = null; // report the load cost only once per worker
  return { lib, loadMs, version: lib.heif_get_version() };
}

function display(img: HeifImageLike): Promise<DisplayTarget> {
  const width = img.get_width();
  const height = img.get_height();
  const target = { data: new Uint8ClampedArray(width * height * 4), width, height };
  return new Promise((resolve, reject) => {
    img.display(target, (r) => (r ? resolve(r) : reject(new Error('libheif display failed'))));
  });
}

export type LibheifDecode = {
  bitmap: ImageBitmap;
  fullWidthPx: number;
  fullHeightPx: number;
  readMs: number;
  parseMs: number;
  pixelsMs: number;
  downscaleMs: number;
  loadMs: number | null;
  thumbDecodeMs: number | null;
  thumbError: string | null;
  /** Size libheif produced for the thumbnail item (proves it decoded the thumb, not the primary). */
  thumbWidthPx: number | null;
  thumbHeightPx: number | null;
};

/**
 * Decodes the primary image at full size, then downscales to `longSidePx`.
 * The caller takes ownership of `bitmap` and must close it.
 * If `thumbItemId` is given, also tries to decode that HEIF thumbnail item (timed separately).
 */
export async function decodeWithLibheif(
  file: Blob,
  longSidePx: number | ((widthPx: number, heightPx: number) => number),
  thumbItemId: number | null,
): Promise<LibheifDecode> {
  const { lib, loadMs } = await loadLibheif();
  const t0 = performance.now();
  const buf = new Uint8Array(await file.arrayBuffer()); // photos only; never for videos (prd 3.13)
  const t1 = performance.now();
  const decoder = new lib.HeifDecoder();
  let images: HeifImageLike[] = [];
  try {
    images = decoder.decode(buf);
    const t2 = performance.now();
    const primary = images.find((i) => i.is_primary()) ?? images[0];
    if (!primary) throw new Error('libheif: no image in file');
    const px = await display(primary);
    const t3 = performance.now();
    const landscape = px.width >= px.height;
    const target = typeof longSidePx === 'number' ? longSidePx : longSidePx(px.width, px.height);
    const bitmap = await createImageBitmap(new ImageData(px.data, px.width, px.height), {
      ...(landscape ? { resizeWidth: target } : { resizeHeight: target }),
      resizeQuality: 'medium',
    });
    const t4 = performance.now();
    let thumb: ThumbDecode | null = null;
    try {
      thumb = thumbItemId === null ? null : await decodeThumbItem(lib, decoder, thumbItemId);
    } catch (e) {
      bitmap.close(); // caller never receives it
      throw e;
    }
    return {
      bitmap,
      fullWidthPx: px.width,
      fullHeightPx: px.height,
      readMs: t1 - t0,
      parseMs: t2 - t1,
      pixelsMs: t3 - t2,
      downscaleMs: t4 - t3,
      loadMs,
      thumbDecodeMs: thumb?.ms ?? null,
      thumbError: thumb?.error ?? null,
      thumbWidthPx: thumb?.widthPx ?? null,
      thumbHeightPx: thumb?.heightPx ?? null,
    };
  } finally {
    for (const img of images) img.free();
    if (decoder.decoder) lib.heif_context_free(decoder.decoder);
  }
}

type ThumbDecode = {
  ms: number | null;
  error: string | null;
  widthPx: number | null;
  heightPx: number | null;
};

async function decodeThumbItem(
  lib: LibHeif,
  decoder: HeifDecoderLike,
  itemId: number,
): Promise<ThumbDecode> {
  const t0 = performance.now();
  const handle = lib.heif_js_context_get_image_handle(decoder.decoder, itemId);
  if (!handle || typeof (handle as { code?: unknown }).code === 'number') {
    return { ms: null, error: 'handle-unavailable', widthPx: null, heightPx: null };
  }
  const img = new lib.HeifImage(handle);
  try {
    const px = await display(img);
    return { ms: performance.now() - t0, error: null, widthPx: px.width, heightPx: px.height };
  } catch {
    return { ms: null, error: 'display-failed', widthPx: null, heightPx: null };
  } finally {
    img.free();
  }
}

export type LibheifThumb = {
  /** Thumbnail pixels with libheif's transforms (irot/imir) applied, ≤ `maxLongSidePx`. */
  bitmap: ImageBitmap;
  widthPx: number;
  heightPx: number;
  readMs: number;
  parseMs: number;
  decodeMs: number;
  loadMs: number | null;
};

/**
 * Tier-1 input for HEIC (prd 3.2.1): decodes ONLY the HEIF thumbnail item (`thmb`, iPhone: hvc1
 * 416×312 or 320×240) via libheif — the primary grid is never decoded. libheif applies the
 * item's `irot`, so the result is upright. The caller takes ownership of `bitmap` and closes it.
 */
export async function decodeLibheifThumbnail(
  file: Blob,
  thumbItemId: number,
  maxLongSidePx: number,
): Promise<LibheifThumb> {
  const { lib, loadMs } = await loadLibheif();
  const t0 = performance.now();
  const buf = new Uint8Array(await file.arrayBuffer()); // photos only (prd 3.13)
  const t1 = performance.now();
  const decoder = new lib.HeifDecoder();
  let images: HeifImageLike[] = [];
  try {
    images = decoder.decode(buf); // parses the container and creates handles; no pixel decode
    const t2 = performance.now();
    const handle = lib.heif_js_context_get_image_handle(decoder.decoder, thumbItemId);
    if (!handle || typeof (handle as { code?: unknown }).code === 'number') {
      throw new Error('libheif: thumbnail handle unavailable');
    }
    const img = new lib.HeifImage(handle);
    let px: DisplayTarget;
    try {
      px = await display(img);
    } finally {
      img.free();
    }
    const scale = Math.min(1, maxLongSidePx / Math.max(px.width, px.height));
    const data = new ImageData(px.data, px.width, px.height);
    const bitmap =
      scale < 1
        ? await createImageBitmap(data, {
            resizeWidth: Math.round(px.width * scale),
            resizeHeight: Math.round(px.height * scale),
            resizeQuality: 'medium',
          })
        : await createImageBitmap(data);
    return {
      bitmap,
      widthPx: px.width,
      heightPx: px.height,
      readMs: t1 - t0,
      parseMs: t2 - t1,
      decodeMs: performance.now() - t2,
      loadMs,
    };
  } finally {
    for (const im of images) im.free();
    if (decoder.decoder) lib.heif_context_free(decoder.decoder);
  }
}
