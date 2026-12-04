/**
 * Full-size preview decode (labelling aid): one original photo → upright ImageBitmap, off the main
 * thread. Native createImageBitmap (EXIF orientation applied by the browser); HEIC without native
 * support → libheif (heic.ts applies irot/imir, so never rotate again). Long side capped at
 * PREVIEW_MAX_LONG_SIDE_PX so 100 % zoom still shows real pixels of typical phone photos.
 */
import * as Comlink from 'comlink';
import { decodeHeic } from './heic';

/** 12 MP phones are 4032 px; 48 MP (8064 px) is downscaled 2× to bound memory (~64 MB RGBA). */
export const PREVIEW_MAX_LONG_SIDE_PX = 4096;

export type PreviewDecode = {
  /** Caller takes ownership (transferred). */
  bitmap: ImageBitmap;
  /** Upright size of the original. */
  widthPx: number;
  heightPx: number;
  path: 'native' | 'libheif';
  decodeMs: number;
};

async function nativeDecode(file: File): Promise<ImageBitmap> {
  const full = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = PREVIEW_MAX_LONG_SIDE_PX / Math.max(full.width, full.height);
  if (scale >= 1) return full;
  try {
    return await createImageBitmap(full, {
      resizeWidth: Math.max(1, Math.round(full.width * scale)),
      resizeHeight: Math.max(1, Math.round(full.height * scale)),
      resizeQuality: 'high',
    });
  } finally {
    full.close();
  }
}

const api = {
  async decode(file: File, ext: string, widthPx: number, heightPx: number): Promise<PreviewDecode> {
    const t0 = performance.now();
    const heic = ext === 'heic' || ext === 'heif';
    let bitmap: ImageBitmap;
    let path: PreviewDecode['path'] = 'native';
    try {
      bitmap = await nativeDecode(file);
    } catch (e) {
      if (!heic) throw e;
      const r = await decodeHeic(file, {
        thumbItemId: null,
        thumbLongSidePx: 0,
        fullLongSidePx: PREVIEW_MAX_LONG_SIDE_PX,
      });
      bitmap = r.full;
      path = 'libheif';
    }
    const out: PreviewDecode = {
      bitmap,
      widthPx,
      heightPx,
      path,
      decodeMs: performance.now() - t0,
    };
    return Comlink.transfer(out, [bitmap]);
  },
};

export type PreviewApi = typeof api;
Comlink.expose(api);
