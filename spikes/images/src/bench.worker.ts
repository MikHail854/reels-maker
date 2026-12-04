/** Benchmark worker: everything production would run off the main thread (conventions §4). */
import { expose } from 'comlink';
import { benchEncodeSlide } from './exportBench';
import { loadLibheif } from './heic';
import { bestThumbnail, parseHeif, readHevcItem } from './heifBoxes';
import { decodeHevcThumb, hevcDecoderConfig } from './heifWebCodecs';
import {
  benchDecode,
  benchExif,
  benchHash,
  benchHeicWebCodecs,
  benchLibheif,
  benchThumb,
} from './photoBench';
import { benchPipeline } from './pipeline';
import { synthPhoto, synthVideo } from './synthetic';
import { benchVideo } from './videoBench';

const api = {
  hash: benchHash,
  exif: benchExif,
  thumb: benchThumb,
  decode: benchDecode,
  libheif: benchLibheif,
  heicWebCodecs: benchHeicWebCodecs,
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
  /** Can WebCodecs decode this file's HEIF thumbnail item (hvc1)? Decides the pipeline HEIC path. */
  async heicWebCodecsProbe(
    file: File,
  ): Promise<{ ok: boolean; codec: string | null; mainFallback: boolean | null }> {
    if (typeof VideoDecoder === 'undefined') return { ok: false, codec: null, mainFallback: null };
    const thumb = bestThumbnail(await parseHeif(file).catch(() => null));
    if (!thumb) return { ok: false, codec: null, mainFallback: null };
    const item = await readHevcItem(file, thumb.id);
    const s = await hevcDecoderConfig(item);
    if (!s.config) return { ok: false, codec: s.codecTried, mainFallback: null };
    try {
      await decodeHevcThumb(item, s.config, thumb.rotationDeg);
      return { ok: true, codec: s.codecTried, mainFallback: s.mainFallback };
    } catch {
      return { ok: false, codec: s.codecTried, mainFallback: s.mainFallback };
    }
  },
  async libheifLoad(): Promise<{ loadMs: number | null; version: string }> {
    const { loadMs, version } = await loadLibheif();
    return { loadMs, version };
  },
};

export type BenchApi = typeof api;

expose(api);
