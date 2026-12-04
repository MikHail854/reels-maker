/**
 * "Pipeline proxy": the image part of per-photo analysis without ML (ML timing comes from T3).
 * exif + partial hash + tier 1 (thumbnail ≥160 px or 256 px decode; prd 3.2.1) + tier 2
 * (512 px decode, prd 3.2.2) + cheap metrics on the pixels (stand-ins for dHash/sharpness/exposure).
 */
import { EXIF_META_PICK, exifrParse, exifrThumbnail } from './exifUtil';
import { decodeLibheifThumbnail, decodeWithLibheif } from './heic';
import { bestThumbnail, parseHeif, readHevcPrimary } from './heifBoxes';
import { decodeHevcImage, hevcDecoderConfig } from './heifWebCodecs';
import { benchHash, fail, readback, resizeOptions, THUMB_MIN_LONG_SIDE_PX } from './photoBench';
import { orientedDims, probeDims } from './probe';
import type { FileResult } from './types';

const TIER1_LONG_SIDE_PX = 256; // prd 3.2.1
const TIER2_LONG_SIDE_PX = 512; // prd 3.2.2

/** How HEIC is decoded in this browser: natively, via libheif (wasm) or via WebCodecs HEVC tiles. */
export type HeicPath = 'native' | 'libheif' | 'webcodecs';
type Img = ImageBitmap | OffscreenCanvas;

/** 9×8 difference hash over a small gray image (stand-in for core's dHash). */
function dhash(bmp: Img): bigint {
  const c = new OffscreenCanvas(9, 8);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2d context unavailable');
  ctx.drawImage(bmp, 0, 0, 9, 8);
  const d = ctx.getImageData(0, 0, 9, 8).data;
  let h = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const i = (y * 9 + x) * 4;
      const a = (d[i] ?? 0) + (d[i + 1] ?? 0) + (d[i + 2] ?? 0);
      const b = (d[i + 4] ?? 0) + (d[i + 5] ?? 0) + (d[i + 6] ?? 0);
      h = (h << 1n) | (a > b ? 1n : 0n);
    }
  }
  return h;
}

/** Variance of the Laplacian on luma + mean luma (stand-ins for sharpness/exposure). */
function metrics(img: ImageData): { lapVar: number; meanLuma: number } {
  const { width: w, height: h, data } = img;
  const luma = new Float32Array(w * h);
  let sum = 0;
  for (let i = 0; i < w * h; i++) {
    const v =
      0.299 * (data[i * 4] ?? 0) + 0.587 * (data[i * 4 + 1] ?? 0) + 0.114 * (data[i * 4 + 2] ?? 0);
    luma[i] = v;
    sum += v;
  }
  let s = 0;
  let s2 = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const l =
        (luma[i - 1] ?? 0) +
        (luma[i + 1] ?? 0) +
        (luma[i - w] ?? 0) +
        (luma[i + w] ?? 0) -
        4 * (luma[i] ?? 0);
      s += l;
      s2 += l * l;
      n++;
    }
  }
  const mean = n ? s / n : 0;
  return { lapVar: n ? s2 / n - mean * mean : 0, meanLuma: sum / (w * h) };
}

/** Embedding preprocessing stand-in: 224×224 RGB readback. */
function embeddingInput(bmp: Img): void {
  const c = new OffscreenCanvas(224, 224);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2d context unavailable');
  ctx.drawImage(bmp, 0, 0, 224, 224);
  ctx.getImageData(0, 0, 224, 224);
}

async function tier1FromThumbnail(file: File): Promise<ImageBitmap | null> {
  const bytes = await exifrThumbnail(file).catch(() => undefined);
  if (!bytes || bytes.length === 0) return null;
  // A corrupt EXIF thumbnail falls back to decoding the main image.
  const bmp = await createImageBitmap(
    new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }),
  ).catch(() => null);
  if (!bmp) return null;
  if (Math.max(bmp.width, bmp.height) >= THUMB_MIN_LONG_SIDE_PX) return bmp;
  bmp.close();
  return null;
}

function analyzeTier1(bmp: Img): void {
  dhash(bmp);
  embeddingInput(bmp);
}

function analyzeTier2(bmp: Img): void {
  metrics(readback(bmp));
}

/** Tier-1 bitmap (256 px long side) derived from an already decoded bitmap. Caller closes it. */
function downscaleTo(bmp: Img, longSidePx: number): Promise<ImageBitmap> {
  const landscape = bmp.width >= bmp.height;
  return createImageBitmap(bmp, {
    ...(landscape ? { resizeWidth: longSidePx } : { resizeHeight: longSidePx }),
    resizeQuality: 'medium',
  });
}

type Tiers = { tier1Source: string; tier1Ms: number; tier2Ms: number };

async function nativeTiers(file: File, kind: string, orientation: number): Promise<Tiers> {
  const t0 = performance.now();
  const thumb = await tier1FromThumbnail(file);
  const raw = await probeDims(file, kind).catch(() => null);
  const oriented = raw ? orientedDims(raw, orientation) : null;
  if (thumb) {
    try {
      analyzeTier1(thumb);
    } finally {
      thumb.close();
    }
    const t1 = performance.now();
    const bmp2 = await createImageBitmap(file, resizeOptions(oriented, TIER2_LONG_SIDE_PX));
    try {
      analyzeTier2(bmp2);
    } finally {
      bmp2.close();
    }
    return { tier1Source: 'thumbnail', tier1Ms: t1 - t0, tier2Ms: performance.now() - t1 };
  }
  // No usable thumbnail: one 512 px decode serves both tiers (a resized decode costs a full decode).
  const bmp2 = await createImageBitmap(file, resizeOptions(oriented, TIER2_LONG_SIDE_PX));
  try {
    analyzeTier2(bmp2);
    const t1 = performance.now();
    const small = await downscaleTo(bmp2, TIER1_LONG_SIDE_PX);
    try {
      analyzeTier1(small);
    } finally {
      small.close();
    }
    return { tier1Source: 'from512', tier1Ms: performance.now() - t1, tier2Ms: t1 - t0 };
  } finally {
    bmp2.close();
  }
}

type HeicTiers = Tiers & { loadMs: number };

/**
 * Tier 1 from the HEIF thumbnail item only (prd 3.2.1); null when there is no ≥160 px thumb.
 * Always libheif, even when WebCodecs decodes HEVC: measured on Edge (real set) a libheif
 * thumbnail costs ~10–20 ms vs ~50–100 ms for a fresh VideoDecoder per 416×312 item.
 */
async function heicThumbTier1(file: File): Promise<{ ms: number; loadMs: number } | null> {
  const thumb = bestThumbnail(await parseHeif(file).catch(() => null));
  if (!thumb || Math.max(thumb.widthPx ?? 0, thumb.heightPx ?? 0) < THUMB_MIN_LONG_SIDE_PX) {
    return null;
  }
  const t0 = performance.now();
  const r = await decodeLibheifThumbnail(file, thumb.id, TIER1_LONG_SIDE_PX);
  try {
    analyzeTier1(r.bitmap);
  } finally {
    r.bitmap.close();
  }
  const loadMs = r.loadMs ?? 0;
  return { ms: performance.now() - t0 - loadMs, loadMs };
}

/** Tier-2 (512 px) HEIC image: libheif full decode, or WebCodecs tiles composed at 512 px. */
async function heicTier2(file: File, path: HeicPath): Promise<{ img: Img; loadMs: number }> {
  if (path === 'webcodecs') {
    const primary = await readHevcPrimary(file);
    const first = primary.tiles[0];
    const { config } = first ? await hevcDecoderConfig(first) : { config: null };
    if (config)
      return { img: await decodeHevcImage(primary, config, TIER2_LONG_SIDE_PX), loadMs: 0 };
  }
  // libheif cannot decode downscaled: full decode, then downscale.
  const r = await decodeWithLibheif(file, TIER2_LONG_SIDE_PX, null);
  return { img: r.bitmap, loadMs: r.loadMs ?? 0 };
}

async function heicTiers(file: File, path: HeicPath): Promise<HeicTiers> {
  const t1 = await heicThumbTier1(file);
  const t0 = performance.now();
  const { img, loadMs } = await heicTier2(file, path);
  try {
    analyzeTier2(img);
    const tier2Ms = performance.now() - t0 - loadMs;
    if (t1) {
      return {
        tier1Source: 'heif-thumb-libheif',
        tier1Ms: t1.ms,
        tier2Ms,
        loadMs: loadMs + t1.loadMs,
      };
    }
    // No usable thumbnail item: tier 1 is downscaled from the tier-2 image.
    const t2 = performance.now();
    const small = await downscaleTo(img, TIER1_LONG_SIDE_PX);
    try {
      analyzeTier1(small);
    } finally {
      small.close();
    }
    return { tier1Source: `from512-${path}`, tier1Ms: performance.now() - t2, tier2Ms, loadMs };
  } finally {
    if (img instanceof ImageBitmap) img.close();
  }
}

function has(meta: unknown, key: string): boolean {
  return (
    typeof meta === 'object' &&
    meta !== null &&
    (meta as Record<string, unknown>)[key] !== undefined
  );
}

export async function benchPipeline(
  file: File,
  kind: string,
  heicPath: HeicPath,
): Promise<FileResult> {
  try {
    const t0 = performance.now();
    // exifr throws on formats it can't parse (e.g. WebP): metadata is optional, the file still gets analyzed.
    let exifOk = true;
    const meta: unknown = await exifrParse(file, {
      pick: EXIF_META_PICK,
      translateValues: false,
    }).catch(() => {
      exifOk = false;
      return undefined;
    });
    const exifMs = performance.now() - t0;
    const o =
      typeof meta === 'object' && meta !== null
        ? (meta as { Orientation?: unknown }).Orientation
        : undefined;
    const orientation = typeof o === 'number' ? o : 1;
    const hash = await benchHash(file, kind);
    const tiers =
      kind === 'heic' && heicPath !== 'native'
        ? await heicTiers(file, heicPath)
        : { ...(await nativeTiers(file, kind, orientation)), loadMs: 0 };
    const ms = performance.now() - t0 - tiers.loadMs;
    return {
      ok: true,
      ms,
      bytes: file.size,
      group: kind,
      facts: {
        exifMs,
        exifOk,
        hasDateTimeOriginal: has(meta, 'DateTimeOriginal'),
        hasGps: typeof (meta as { latitude?: unknown } | undefined)?.latitude === 'number',
        hashMs: hash.ms,
        tier1Source: tiers.tier1Source,
        tier1Ms: tiers.tier1Ms,
        tier2Ms: tiers.tier2Ms,
      },
    };
  } catch (e) {
    return fail(e, file, kind);
  }
}
