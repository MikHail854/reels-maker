/**
 * prd 2.4 carousel slide export: cover-crop to 1080×1350, JPEG q0.90 via OffscreenCanvas
 * (canvas output carries no metadata). Runs in workers.
 */
import { exifrOrientationSafe } from './exifUtil';
import { decodeWithLibheif } from './heic';
import { fail, resizeOptions } from './photoBench';
import { orientedDims, probeDims } from './probe';
import { round } from './stats';
import type { FileResult } from './types';

export const SLIDE_W = 1080; // prd 2.4
export const SLIDE_H = 1350; // prd 2.4
export const JPEG_QUALITY = 0.9; // prd 2.4

export type SlideResult = { result: FileResult; jpeg: Blob | null };

/** Long side that makes a w×h image just cover the slide (never upscales). */
function coverLongSide(widthPx: number, heightPx: number): number {
  const scale = Math.max(SLIDE_W / widthPx, SLIDE_H / heightPx);
  return Math.ceil(Math.max(widthPx, heightPx) * Math.min(1, scale));
}

/** Decodes just large enough to cover the slide. HEIC without native support → libheif (full decode). */
async function decodeForSlide(
  file: File,
  kind: string,
  heicNative: boolean,
): Promise<{ bmp: ImageBitmap; path: string; loadMs: number }> {
  if (kind === 'heic' && !heicNative) {
    const r = await decodeWithLibheif(file, coverLongSide, null);
    return { bmp: r.bitmap, path: 'libheif', loadMs: r.loadMs ?? 0 };
  }
  const raw = await probeDims(file, kind).catch(() => null);
  const oriented = raw ? orientedDims(raw, await exifrOrientationSafe(file)) : null;
  const target = oriented ? coverLongSide(oriented.widthPx, oriented.heightPx) : null;
  const bmp = await createImageBitmap(file, resizeOptions(oriented, target));
  return { bmp, path: 'native', loadMs: 0 };
}

export async function benchEncodeSlide(
  file: File,
  kind: string,
  heicNative: boolean,
): Promise<SlideResult> {
  try {
    const tStart = performance.now();
    const { bmp, path, loadMs } = await decodeForSlide(file, kind, heicNative);
    const t0 = tStart + loadMs; // exclude the one-off libheif wasm load
    const t1 = performance.now();
    const canvas = new OffscreenCanvas(SLIDE_W, SLIDE_H);
    try {
      const ctx = canvas.getContext('2d', { colorSpace: 'srgb' });
      if (!ctx) throw new Error('2d context unavailable');
      const s = Math.max(SLIDE_W / bmp.width, SLIDE_H / bmp.height);
      const sw = SLIDE_W / s;
      const sh = SLIDE_H / s;
      ctx.drawImage(
        bmp,
        (bmp.width - sw) / 2,
        (bmp.height - sh) / 2,
        sw,
        sh,
        0,
        0,
        SLIDE_W,
        SLIDE_H,
      );
    } finally {
      bmp.close();
    }
    const t2 = performance.now();
    const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY });
    const t3 = performance.now();
    return {
      jpeg,
      result: {
        ok: true,
        ms: t3 - t0,
        bytes: file.size,
        group: kind,
        facts: {
          decodePath: path,
          decodeMs: t1 - t0,
          drawMs: t2 - t1,
          encodeMs: t3 - t2,
          jpegKB: round(jpeg.size / 1024),
        },
      },
    };
  } catch (e) {
    return { result: fail(e, file, kind), jpeg: null };
  }
}
