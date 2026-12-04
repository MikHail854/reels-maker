/** Benchmark worker: everything production would run off the main thread (conventions §4). */
import { expose } from 'comlink';
import { benchEncodeSlide } from './exportBench';
import { loadLibheif } from './heic';
import { benchDecode, benchExif, benchHash, benchLibheif, benchThumb } from './photoBench';
import { benchPipeline } from './pipeline';
import { synthPhoto, synthVideo } from './synthetic';
import { benchVideo } from './videoBench';

const api = {
  hash: benchHash,
  exif: benchExif,
  thumb: benchThumb,
  decode: benchDecode,
  libheif: benchLibheif,
  pipeline: benchPipeline,
  video: benchVideo,
  encodeSlide: benchEncodeSlide,
  synthPhoto,
  synthVideo,
  /** True when this worker's createImageBitmap decodes HEIC (prd 3.2.4 native path). */
  async heicNative(file: File): Promise<boolean> {
    try {
      const bmp = await createImageBitmap(file, { resizeWidth: 64, resizeQuality: 'low' });
      bmp.close();
      return true;
    } catch {
      return false;
    }
  },
  async libheifLoad(): Promise<{ loadMs: number | null; version: string }> {
    const { loadMs, version } = await loadLibheif();
    return { loadMs, version };
  },
};

export type BenchApi = typeof api;

expose(api);
