/**
 * Feature worker (pool of min(4, hardwareConcurrency − 1), prd 3.13): EXIF → tier-1 (≤ 256 px, EXIF thumb
 * or HEIF thumbnail item if ≥ 160 px) → dHash/hist; tier-2 (512 px) → sharpness/exposure/colorfulness;
 * optional FaceDetector. HEIC: native createImageBitmap where supported (Safari), else libheif
 * (lazy wasm). One image decoded at a time; every ImageBitmap is closed in `finally`.
 */
import type { FaceDetector } from '@mediapipe/tasks-vision';
import * as Comlink from 'comlink';
import { drawOriented, fitShortSide, pixels, toJpeg } from './canvas';
import {
  ANALYSIS_VERSION,
  TIER1_LONG_SIDE_PX,
  TIER1_MIN_THUMB_PX,
  TIER1_SHORT_SIDE_EXPERIMENT_PX,
  TIER2_LONG_SIDE_PX,
} from './config';
import { exifrParse, exifrThumbnail } from './exifrHeic';
import { createDetector, detectSummary } from './faces';
import { decodeHeic } from './heic';
import { bestThumbnail, parseHeif } from './heifBoxes';
import { itemId } from './ids';
import { dHashHex, histogram64, tier2Metrics } from './imageMetrics';
import type { FaceSummary, ItemError, ItemRecord, Tier1Mode } from './types';

let detector: FaceDetector | null = null;

type Meta = { timeMs: number | null; hasMake: boolean; hasGps: boolean; orientation: number };

/** null = not probed yet in this worker; HEIC goes to libheif once native decode failed. */
let heicNative: boolean | null = null;

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
}

async function readMeta(file: File): Promise<Meta> {
  try {
    // latitude/longitude are derived from the raw GPS tags, which must be picked too.
    const raw: unknown = await exifrParse(file, {
      pick: [
        'DateTimeOriginal',
        'Make',
        'Orientation',
        'GPSLatitude',
        'GPSLongitude',
        'GPSLatitudeRef',
        'GPSLongitudeRef',
        'latitude',
        'longitude',
      ],
      translateValues: false,
    });
    const m = asRecord(raw);
    const dto = m['DateTimeOriginal'];
    const orientation = typeof m['Orientation'] === 'number' ? m['Orientation'] : 1;
    return {
      timeMs: dto instanceof Date && !Number.isNaN(dto.getTime()) ? dto.getTime() : null,
      hasMake: typeof m['Make'] === 'string' && m['Make'].trim() !== '',
      hasGps: typeof m['latitude'] === 'number' && Number.isFinite(m['latitude']),
      orientation,
    };
  } catch {
    return { timeMs: null, hasMake: false, hasGps: false, orientation: 1 };
  }
}

/** EXIF thumbnail ≥ 160 px long side, oriented like the main image (prd 3.2.1). */
async function thumbCanvas(file: File, orientation: number): Promise<OffscreenCanvas | null> {
  let bmp: ImageBitmap | null = null;
  try {
    const thumb: unknown = await exifrThumbnail(file);
    if (!(thumb instanceof Uint8Array) || thumb.byteLength === 0) return null;
    const bytes = new Uint8Array(thumb.byteLength);
    bytes.set(thumb);
    bmp = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }), {
      imageOrientation: 'none',
    });
    if (Math.max(bmp.width, bmp.height) < TIER1_MIN_THUMB_PX) return null;
    return drawOriented(bmp, orientation, TIER1_LONG_SIDE_PX);
  } catch {
    return null;
  } finally {
    bmp?.close();
  }
}

function tier1FromTier2(c512: OffscreenCanvas, mode: Tier1Mode): OffscreenCanvas {
  if (mode !== 'short224') return drawOriented(c512, 1, TIER1_LONG_SIDE_PX);
  const { w, h } = fitShortSide(c512, TIER1_SHORT_SIDE_EXPERIMENT_PX);
  return drawOriented(c512, 1, Math.max(w, h));
}

function isHeic(ext: string): boolean {
  return ext === 'heic' || ext === 'heif';
}

type Decoded = {
  c512: OffscreenCanvas;
  widthPx: number;
  heightPx: number;
  /** Tier-1 canvas from the HEIF thumbnail item (libheif path), already upright. */
  heifThumb: OffscreenCanvas | null;
  thumbMs: number | null;
  path: 'native' | 'libheif';
};

async function decodeNative(file: File): Promise<Decoded> {
  const full = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const c512 = drawOriented(full, 1, TIER2_LONG_SIDE_PX);
    return {
      c512,
      widthPx: full.width,
      heightPx: full.height,
      heifThumb: null,
      thumbMs: null,
      path: 'native',
    };
  } finally {
    full.close(); // release the full-size bitmap before anything else
  }
}

/** HEIC without native support: libheif; tier 1 from the HEIF thumbnail item if ≥ 160 px (prd 3.2.1). */
async function decodeLibheif(file: File, wantThumb: boolean): Promise<Decoded> {
  const info = wantThumb ? await parseHeif(file).catch(() => null) : null;
  const best = bestThumbnail(info);
  const thumbOk =
    best !== null && Math.max(best.widthPx ?? 0, best.heightPx ?? 0) >= TIER1_MIN_THUMB_PX;
  const r = await decodeHeic(file, {
    thumbItemId: thumbOk ? best.id : null,
    thumbLongSidePx: TIER1_LONG_SIDE_PX,
    fullLongSidePx: TIER2_LONG_SIDE_PX,
  });
  try {
    return {
      c512: drawOriented(r.full, 1, TIER2_LONG_SIDE_PX),
      heifThumb: r.thumb ? drawOriented(r.thumb, 1, TIER1_LONG_SIDE_PX) : null,
      widthPx: r.widthPx,
      heightPx: r.heightPx,
      thumbMs: r.thumbMs,
      path: 'libheif',
    };
  } finally {
    r.full.close();
    r.thumb?.close();
  }
}

/** Tier-2 canvas (512 px, upright) + full-size dims; HEIC falls back to libheif (prd 3.2.4). */
async function decodeTier2(file: File, ext: string, wantThumb: boolean): Promise<Decoded> {
  if (!isHeic(ext) || heicNative !== false) {
    try {
      const d = await decodeNative(file);
      if (isHeic(ext)) heicNative = true;
      return d;
    } catch (e) {
      if (!isHeic(ext)) throw e;
      heicNative = false;
    }
  }
  return decodeLibheif(file, wantThumb);
}

const api = {
  async init(withFaces: boolean): Promise<string | null> {
    if (!withFaces || detector) return null;
    try {
      detector = await createDetector();
      return null;
    } catch (e) {
      return `E_MODEL_LOAD_FAILED: face detector: ${String(e)}`; // prd 3.2.6 → faces = null
    }
  },

  async analyze(
    file: File,
    relPath: string,
    tier1Mode: Tier1Mode,
  ): Promise<ItemRecord | ItemError> {
    const id = await itemId(file, relPath);
    const ext = (relPath.split('.').pop() ?? '').toLowerCase();
    const t0 = performance.now();
    const meta = await readMeta(file);
    const t1 = performance.now();

    let decoded: Decoded;
    try {
      decoded = await decodeTier2(file, ext, tier1Mode === 'thumb-first');
    } catch (e) {
      return { id, ext, code: 'E_DECODE_FAILED', detail: String(e) }; // prd 3.2.4: item excluded, run continues
    }
    const { c512, widthPx, heightPx, heifThumb } = decoded;
    const m2 = tier2Metrics(pixels(c512, c512.width, c512.height));
    const t2 = performance.now();

    let faces: FaceSummary | null = null;
    if (detector) faces = detectSummary(detector, c512);
    const t3 = performance.now();

    const thumb =
      heifThumb ??
      (tier1Mode === 'thumb-first' && !isHeic(ext)
        ? await thumbCanvas(file, meta.orientation)
        : null);
    const c256 = thumb ?? tier1FromTier2(c512, tier1Mode);
    const dHash = dHashHex(pixels(c256, 9, 8));
    const hist = histogram64(pixels(c256, c256.width, c256.height));
    const tier1 = await toJpeg(c256, 0.92);
    const t4 = performance.now();

    return {
      key: `${id}|${tier1Mode}|v${String(ANALYSIS_VERSION)}`,
      id,
      ext,
      isPng: ext === 'png',
      hasMake: meta.hasMake,
      timeMs: meta.timeMs ?? file.lastModified,
      timeSource: meta.timeMs === null ? 'lastModified' : 'exif',
      widthPx,
      heightPx,
      tier1Source: heifThumb
        ? 'heif-thumb'
        : thumb
          ? 'exif-thumb'
          : tier1Mode === 'short224'
            ? 'short224'
            : 'decode',
      decodePath: decoded.path,
      hasGps: meta.hasGps,
      tier1,
      dHash,
      hist,
      ...m2,
      faces,
      // HEIC via libheif: the thumbnail item is decoded with the primary (one parse); its cost moves to tier 1.
      timings: {
        metaMs: t1 - t0,
        tier2Ms: t2 - t1 - (decoded.thumbMs ?? 0),
        facesMs: t3 - t2,
        tier1Ms: t4 - t3 + (decoded.thumbMs ?? 0),
      },
    };
  },
};

export type FeaturesApi = typeof api;
Comlink.expose(api);
