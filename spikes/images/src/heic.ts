/**
 * libheif-js (LGPL-3.0, loaded lazily as a separate wasm module — allowed by conventions §6)
 * wrapper used inside workers (prd 3.2.4). The JS API decodes only at full size: there is no
 * downscaled decode, so we downscale afterwards via createImageBitmap(ImageData, resize).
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
    let thumb: { ms: number | null; error: string | null } | null = null;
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
    };
  } finally {
    for (const img of images) img.free();
    if (decoder.decoder) lib.heif_context_free(decoder.decoder);
  }
}

async function decodeThumbItem(
  lib: LibHeif,
  decoder: HeifDecoderLike,
  itemId: number,
): Promise<{ ms: number | null; error: string | null }> {
  const t0 = performance.now();
  const handle = lib.heif_js_context_get_image_handle(decoder.decoder, itemId);
  if (!handle || typeof (handle as { code?: unknown }).code === 'number') {
    return { ms: null, error: 'handle-unavailable' };
  }
  const img = new lib.HeifImage(handle);
  try {
    await display(img);
    return { ms: performance.now() - t0, error: null };
  } catch {
    return { ms: null, error: 'display-failed' };
  } finally {
    img.free();
  }
}
