/** Per-photo benchmarks. Run inside workers (bench.worker.ts). One decoded image at a time. */
import {
  orientation as exifrOrientation,
  parse as exifrParse,
  thumbnail as exifrThumbnail,
} from 'exifr';
import { parseHeif } from './heifBoxes';
import { decodeWithLibheif } from './heic';
import { orientedDims, probeDims, type Dims } from './probe';
import { errorCategory, round } from './stats';
import type { Facts, FileResult } from './types';

/** prd 3.1.4: partial hash window. */
const HASH_WINDOW_BYTES = 64 * 1024;
/** prd 3.2.1: embedded thumbnail usable when its long side is ≥ 160 px. */
export const THUMB_MIN_LONG_SIDE_PX = 160;
/** Two aspect ratios "match" within 3% (thumbnail vs main image). */
const ASPECT_TOLERANCE = 0.03;

export function fail(e: unknown, file: File, group: string, facts: Facts = {}): FileResult {
  return { ok: false, ms: 0, bytes: file.size, group, error: errorCategory(e, file.name), facts };
}

/** prd 3.1.4: size + SHA-256 of the first and last 64 KB. */
export async function benchHash(file: File, group: string): Promise<FileResult> {
  try {
    const t0 = performance.now();
    const head = new Uint8Array(await file.slice(0, HASH_WINDOW_BYTES).arrayBuffer());
    const tail = new Uint8Array(
      await file.slice(Math.max(0, file.size - HASH_WINDOW_BYTES)).arrayBuffer(),
    );
    const buf = new Uint8Array(8 + head.length + tail.length);
    new DataView(buf.buffer).setBigUint64(0, BigInt(file.size));
    buf.set(head, 8);
    buf.set(tail, 8 + head.length);
    await crypto.subtle.digest('SHA-256', buf);
    return {
      ok: true,
      ms: performance.now() - t0,
      bytes: head.length + tail.length,
      group,
      facts: {},
    };
  } catch (e) {
    return fail(e, file, group);
  }
}

const EXIF_PICK = [
  'DateTimeOriginal',
  'OffsetTimeOriginal',
  'Make',
  'Model',
  'Orientation',
  'GPSLatitude',
  'GPSLongitude',
  'GPSLatitudeRef',
  'GPSLongitudeRef',
  'latitude',
  'longitude',
];

function field(meta: unknown, key: string): unknown {
  return typeof meta === 'object' && meta !== null
    ? (meta as Record<string, unknown>)[key]
    : undefined;
}

/** prd 3.1.5: photo metadata via exifr. Reports presence only (no values leave the worker). */
export async function benchExif(file: File, group: string): Promise<FileResult> {
  try {
    const t0 = performance.now();
    const meta: unknown = await exifrParse(file, { pick: EXIF_PICK, translateValues: false });
    const ms = performance.now() - t0;
    const lat = field(meta, 'latitude');
    const orientation = field(meta, 'Orientation');
    return {
      ok: true,
      ms,
      bytes: file.size,
      group,
      facts: {
        hasExif: meta !== undefined && meta !== null,
        hasDateTimeOriginal: field(meta, 'DateTimeOriginal') !== undefined,
        hasOffsetTimeOriginal: field(meta, 'OffsetTimeOriginal') !== undefined,
        hasGps: typeof lat === 'number' && Number.isFinite(lat),
        hasMakeModel: field(meta, 'Make') !== undefined || field(meta, 'Model') !== undefined,
        orientation: typeof orientation === 'number' ? String(orientation) : 'none',
      },
    };
  } catch (e) {
    return fail(e, file, group);
  }
}

function aspectClose(a: number, b: number): boolean {
  return Math.abs(a - b) / Math.max(a, b) <= ASPECT_TOLERANCE;
}

async function rawDimsAndOrientation(
  file: File,
  kind: string,
): Promise<{ raw: Dims | null; orientation: number }> {
  const orientation = (await exifrOrientation(file).catch(() => undefined)) ?? 1;
  if (kind === 'heic') {
    const info = await parseHeif(file).catch(() => null);
    const p = info?.primary;
    return {
      raw: p?.widthPx && p.heightPx ? { widthPx: p.widthPx, heightPx: p.heightPx } : null,
      orientation,
    };
  }
  return { raw: await probeDims(file, kind).catch(() => null), orientation };
}

/** Orientation verdict for a thumbnail: does it need EXIF orientation applied by us? */
function thumbOrientationFacts(thumb: Dims, raw: Dims | null, orientation: number): Facts {
  if (!raw) return { thumbNeedsRotation: null, thumbAspectMismatch: null };
  const ta = thumb.widthPx / thumb.heightPx;
  const rawA = raw.widthPx / raw.heightPx;
  const or = orientedDims(raw, orientation);
  const orA = or.widthPx / or.heightPx;
  const matchesRaw = aspectClose(ta, rawA);
  const matchesOriented = aspectClose(ta, orA);
  let needsRotation: boolean | null = null;
  if (orientation >= 5 && orientation <= 8) {
    if (matchesRaw && !matchesOriented) needsRotation = true;
    else if (matchesOriented && !matchesRaw) needsRotation = false;
  }
  return {
    thumbNeedsRotation: needsRotation,
    thumbAspectMismatch: !matchesRaw && !matchesOriented,
  };
}

async function heifThumbFacts(file: File): Promise<Facts> {
  const t0 = performance.now();
  const info = await parseHeif(file).catch(() => null);
  const best = info?.thumbnails
    .filter((t) => t.widthPx && t.heightPx)
    .sort(
      (a, b) =>
        Math.max(b.widthPx ?? 0, b.heightPx ?? 0) - Math.max(a.widthPx ?? 0, a.heightPx ?? 0),
    )[0];
  const longSide = best ? Math.max(best.widthPx ?? 0, best.heightPx ?? 0) : null;
  return {
    heifParseMs: performance.now() - t0,
    heifParsed: info !== null,
    heifThumbItem: info ? info.thumbnails.length > 0 : null,
    heifThumbCodec: best?.type ?? null,
    heifThumbLongSidePx: longSide,
    heifThumbGe160: longSide === null ? (info ? false : null) : longSide >= THUMB_MIN_LONG_SIDE_PX,
    heifIrotDeg: info ? String(info.primaryRotationDeg) : null,
  };
}

/** prd 3.2.1: embedded EXIF thumbnail presence/size/extract time and orientation behaviour. */
export async function benchThumb(file: File, kind: string): Promise<FileResult> {
  try {
    const { raw, orientation } = await rawDimsAndOrientation(file, kind);
    const heif = kind === 'heic' ? await heifThumbFacts(file) : {};
    const t0 = performance.now();
    const bytes = await exifrThumbnail(file);
    const extractMs = performance.now() - t0;
    const base: Facts = { orientation: String(orientation), extractMs, ...heif };
    if (!bytes || bytes.length === 0) {
      return {
        ok: true,
        ms: extractMs,
        bytes: file.size,
        group: kind,
        facts: { ...base, hasThumb: false, usableForTier1: false },
      };
    }
    const t1 = performance.now();
    const bmp = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }), {
      imageOrientation: 'none',
    });
    const thumb = { widthPx: bmp.width, heightPx: bmp.height };
    bmp.close();
    const decodeMs = performance.now() - t1;
    const longSide = Math.max(thumb.widthPx, thumb.heightPx);
    const orient = thumbOrientationFacts(thumb, raw, orientation);
    return {
      ok: true,
      ms: extractMs + decodeMs,
      bytes: file.size,
      group: kind,
      facts: {
        ...base,
        ...orient,
        hasThumb: true,
        thumbDecodeMs: decodeMs,
        thumbKB: round(bytes.length / 1024),
        thumbLongSidePx: longSide,
        thumbGe160: longSide >= THUMB_MIN_LONG_SIDE_PX,
        usableForTier1: longSide >= THUMB_MIN_LONG_SIDE_PX && orient.thumbAspectMismatch !== true,
      },
    };
  } catch (e) {
    return fail(e, file, kind);
  }
}

/** Resize options for a long-side target, given oriented dims (null → full-size decode). */
export function resizeOptions(
  oriented: Dims | null,
  longSidePx: number | null,
  quality: ResizeQuality = 'medium',
): ImageBitmapOptions {
  const base: ImageBitmapOptions = { imageOrientation: 'from-image' };
  if (longSidePx === null) return base;
  const landscape = !oriented || oriented.widthPx >= oriented.heightPx;
  return {
    ...base,
    resizeQuality: quality,
    ...(landscape ? { resizeWidth: longSidePx } : { resizeHeight: longSidePx }),
  };
}

/** Draws the whole bitmap into a 1×1 canvas and reads it: forces the pixels to exist. */
export function touch(bmp: ImageBitmap): void {
  const c = new OffscreenCanvas(1, 1);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2d context unavailable');
  ctx.drawImage(bmp, 0, 0, 1, 1);
  ctx.getImageData(0, 0, 1, 1);
}

/** Draws a bitmap to a canvas and reads pixels back (what metrics/embedding code will do). */
export function readback(bmp: ImageBitmap): ImageData {
  const canvas = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2d context unavailable');
  ctx.drawImage(bmp, 0, 0);
  return ctx.getImageData(0, 0, bmp.width, bmp.height);
}

/** prd 3.2.1/3.2.2: createImageBitmap with resize (or full size when `longSidePx` is null). */
export async function benchDecode(
  file: File,
  kind: string,
  longSidePx: number | null,
  quality: ResizeQuality = 'medium',
): Promise<FileResult> {
  try {
    const tp = performance.now();
    const { raw, orientation } = await rawDimsAndOrientation(file, kind);
    const oriented = raw ? orientedDims(raw, orientation) : null;
    const probeMs = performance.now() - tp;
    const t0 = performance.now();
    const bmp = await createImageBitmap(file, resizeOptions(oriented, longSidePx, quality));
    const ms = performance.now() - t0;
    try {
      // Force rasterization the same way for every variant (a bitmap may be decoded lazily).
      const tt = performance.now();
      touch(bmp);
      const touchMs = performance.now() - tt;
      const outLong = Math.max(bmp.width, bmp.height);
      const facts: Facts = {
        probeMs,
        touchMs,
        decodePlusTouchMs: ms + touchMs,
        megapixels: raw ? round((raw.widthPx * raw.heightPx) / 1e6) : null,
        outLongSidePx: outLong,
        hitTarget: longSidePx === null ? null : outLong === longSidePx,
        orientationApplied: oriented
          ? aspectClose(bmp.width / bmp.height, oriented.widthPx / oriented.heightPx)
          : null,
      };
      if (longSidePx !== null) {
        const tr = performance.now();
        readback(bmp);
        facts.readbackMs = performance.now() - tr;
      }
      return { ok: true, ms, bytes: file.size, group: kind, facts };
    } finally {
      bmp.close();
    }
  } catch (e) {
    return fail(e, file, kind);
  }
}

/** prd 3.2.4: HEIC via libheif-js in a worker (full decode, then downscale to 512). */
export async function benchLibheif(file: File): Promise<FileResult> {
  try {
    const info = await parseHeif(file).catch(() => null);
    const thumbId = info?.thumbnails[0]?.id ?? null;
    const t0 = performance.now();
    const r = await decodeWithLibheif(file, 512, thumbId);
    // Exclude the one-off wasm load (reported separately as libheifLoadMs).
    const ms = performance.now() - t0 - (r.loadMs ?? 0);
    r.bitmap.close();
    return {
      ok: true,
      ms,
      bytes: file.size,
      group: 'heic',
      facts: {
        libheifLoadMs: r.loadMs,
        readMs: r.readMs,
        parseMs: r.parseMs,
        fullDecodeMs: r.pixelsMs,
        downscaleTo512Ms: r.downscaleMs,
        megapixels: round((r.fullWidthPx * r.fullHeightPx) / 1e6),
        thumbItemDecodeMs: r.thumbDecodeMs,
        thumbItemDecodeError: r.thumbError,
      },
    };
  } catch (e) {
    return fail(e, file, 'heic');
  }
}
