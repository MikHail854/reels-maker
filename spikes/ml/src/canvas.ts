/** OffscreenCanvas helpers shared by the workers (no DOM needed). */
import { resizeBicubic } from './resample';
import type { PreprocessConfig } from './types';

type Sized = { readonly width: number; readonly height: number };

function ctx2d(
  w: number,
  h: number,
): { canvas: OffscreenCanvas; ctx: OffscreenCanvasRenderingContext2D } {
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2d context unavailable');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return { canvas, ctx };
}

export function fitLongSide(src: Sized, longSide: number): { w: number; h: number } {
  const scale = Math.min(1, longSide / Math.max(src.width, src.height));
  return {
    w: Math.max(1, Math.round(src.width * scale)),
    h: Math.max(1, Math.round(src.height * scale)),
  };
}

/**
 * Draws `src` scaled to ≤ `longSide`, applying EXIF `orientation` (1–8) once.
 * Used for EXIF thumbnails, which are stored unrotated (pixels of a main image decoded with
 * imageOrientation 'from-image' are already upright → pass 1).
 */
export function drawOriented(
  src: CanvasImageSource & Sized,
  orientation: number,
  longSide: number,
): OffscreenCanvas {
  const { w, h } = fitLongSide(src, longSide);
  const swap = orientation >= 5 && orientation <= 8;
  const { canvas, ctx } = ctx2d(swap ? h : w, swap ? w : h);
  const transforms: Record<number, [number, number, number, number, number, number]> = {
    2: [-1, 0, 0, 1, w, 0],
    3: [-1, 0, 0, -1, w, h],
    4: [1, 0, 0, -1, 0, h],
    5: [0, 1, 1, 0, 0, 0],
    6: [0, 1, -1, 0, h, 0],
    7: [0, -1, -1, 0, h, w],
    8: [0, -1, 1, 0, 0, w],
  };
  const t = transforms[orientation];
  if (t) ctx.transform(...t);
  ctx.drawImage(src, 0, 0, w, h);
  return canvas;
}

export function pixels(src: CanvasImageSource & Sized, w: number, h: number): ImageData {
  const { ctx } = ctx2d(w, h);
  ctx.drawImage(src, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

/** Scales so the short side is `shortSide` (never upscales). */
export function fitShortSide(src: Sized, shortSide: number): { w: number; h: number } {
  const scale = Math.min(1, shortSide / Math.min(src.width, src.height));
  return {
    w: Math.max(1, Math.round(src.width * scale)),
    h: Math.max(1, Math.round(src.height * scale)),
  };
}

/** HF `get_resize_output_image_size` for `shortest_edge`: long side = int(size · long / short). */
export function hfShortestEdge(w: number, h: number, size: number): { w: number; h: number } {
  return w <= h
    ? { w: size, h: Math.trunc((size * h) / w) }
    : { w: Math.trunc((size * w) / h), h: size };
}

/**
 * Model preprocessing → NCHW float32, matching the HF processor (reels-media-pipeline §0):
 * PIL-compatible bicubic resize (resample.ts); CLIP: shortest edge → size, center crop ((W−s)//2);
 * SigLIP: squash to size×size. Then (x/255 − mean)/std. Verified by "Verify preprocessing".
 */
export function preprocess(
  src: CanvasImageSource & Sized,
  cfg: PreprocessConfig,
  out: Float32Array,
  offset: number,
): void {
  const s = cfg.size;
  const native = pixels(src, src.width, src.height);
  const target =
    cfg.resize === 'shortest-edge'
      ? hfShortestEdge(native.width, native.height, s)
      : { w: s, h: s };
  const r = resizeBicubic(native, target.w, target.h);
  const left = Math.floor((r.width - s) / 2);
  const top = Math.floor((r.height - s) / 2);
  const plane = s * s;
  for (let c = 0; c < 3; c++) {
    const mean = cfg.mean[c] ?? 0;
    const std = cfg.std[c] ?? 1;
    const base = offset + c * plane;
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        const v = r.data[((y + top) * r.width + (x + left)) * 4 + c] ?? 0;
        out[base + y * s + x] = (v / 255 - mean) / std;
      }
    }
  }
}

export async function toJpeg(canvas: OffscreenCanvas, quality = 0.9): Promise<Blob> {
  return canvas.convertToBlob({ type: 'image/jpeg', quality });
}
