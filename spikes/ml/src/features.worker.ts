/**
 * Feature worker (pool of min(4, hardwareConcurrency − 1), prd 3.13): EXIF → tier-1 (≤ 256 px, EXIF thumb
 * if ≥ 160 px) → dHash/hist; tier-2 (512 px) → sharpness/exposure/colorfulness; optional FaceDetector.
 * One image decoded at a time; every ImageBitmap is closed in `finally`.
 */
import type { FaceDetector } from '@mediapipe/tasks-vision';
import * as Comlink from 'comlink';
import exifr from 'exifr';
import { drawOriented, fitShortSide, pixels, toJpeg } from './canvas';
import {
  ANALYSIS_VERSION,
  TIER1_LONG_SIDE_PX,
  TIER1_MIN_THUMB_PX,
  TIER1_SHORT_SIDE_EXPERIMENT_PX,
  TIER2_LONG_SIDE_PX,
} from './config';
import { createDetector, detectSummary } from './faces';
import { itemId } from './ids';
import { dHashHex, histogram64, tier2Metrics } from './imageMetrics';
import type { FaceSummary, ItemError, ItemRecord, Tier1Mode } from './types';

let detector: FaceDetector | null = null;

type Meta = { timeMs: number | null; hasMake: boolean; orientation: number };

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
}

async function readMeta(file: File): Promise<Meta> {
  try {
    const raw: unknown = await exifr.parse(file, {
      pick: ['DateTimeOriginal', 'Make', 'Orientation'],
      translateValues: false,
    });
    const m = asRecord(raw);
    const dto = m['DateTimeOriginal'];
    const orientation = typeof m['Orientation'] === 'number' ? m['Orientation'] : 1;
    return {
      timeMs: dto instanceof Date && !Number.isNaN(dto.getTime()) ? dto.getTime() : null,
      hasMake: typeof m['Make'] === 'string' && m['Make'].trim() !== '',
      orientation,
    };
  } catch {
    return { timeMs: null, hasMake: false, orientation: 1 };
  }
}

/** EXIF thumbnail ≥ 160 px long side, oriented like the main image (prd 3.2.1). */
async function thumbCanvas(file: File, orientation: number): Promise<OffscreenCanvas | null> {
  let bmp: ImageBitmap | null = null;
  try {
    const thumb: unknown = await exifr.thumbnail(file);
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

    let full: ImageBitmap;
    try {
      full = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch (e) {
      return { id, ext, code: 'E_DECODE_FAILED', detail: String(e) }; // prd 3.2.4: item excluded, run continues
    }
    const widthPx = full.width;
    const heightPx = full.height;
    let c512: OffscreenCanvas;
    try {
      c512 = drawOriented(full, 1, TIER2_LONG_SIDE_PX);
    } finally {
      full.close(); // release the full-size bitmap before anything else
    }
    const m2 = tier2Metrics(pixels(c512, c512.width, c512.height));
    const t2 = performance.now();

    let faces: FaceSummary | null = null;
    if (detector) faces = detectSummary(detector, c512);
    const t3 = performance.now();

    const thumb = tier1Mode === 'thumb-first' ? await thumbCanvas(file, meta.orientation) : null;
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
      tier1Source: thumb ? 'exif-thumb' : tier1Mode === 'short224' ? 'short224' : 'decode',
      tier1,
      dHash,
      hist,
      ...m2,
      faces,
      timings: { metaMs: t1 - t0, tier2Ms: t2 - t1, facesMs: t3 - t2, tier1Ms: t4 - t3 },
    };
  },
};

export type FeaturesApi = typeof api;
Comlink.expose(api);
