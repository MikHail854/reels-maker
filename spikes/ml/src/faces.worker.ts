/** Faces benchmark worker: Face Detector vs Face Landmarker (blendshapes) on 512 px images (planning §3). */
import * as Comlink from 'comlink';
import { drawOriented } from './canvas';
import { TIER2_LONG_SIDE_PX } from './config';
import {
  createDetector,
  createLandmarker,
  detectSummary,
  landmarkSummary,
  type LandmarkSummary,
} from './faces';
import { timingStats } from './imageMetrics';
import type { FaceBenchResult, FaceSummary } from './types';

export type FaceBenchOutput = {
  result: FaceBenchResult;
  perImage: (FaceSummary | LandmarkSummary)[];
};

async function to512(blob: Blob): Promise<OffscreenCanvas> {
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  try {
    return drawOriented(bmp, 1, TIER2_LONG_SIDE_PX);
  } finally {
    bmp.close();
  }
}

const api = {
  async bench(blobs: readonly Blob[], task: 'detector' | 'landmarker'): Promise<FaceBenchOutput> {
    const t0 = performance.now();
    let run: (c: OffscreenCanvas) => FaceSummary | LandmarkSummary;
    let close: () => void;
    try {
      if (task === 'detector') {
        const det = await createDetector();
        run = (c) => detectSummary(det, c);
        close = () => det.close();
      } else {
        const lm = await createLandmarker();
        run = (c) => landmarkSummary(lm, c);
        close = () => lm.close();
      }
    } catch (e) {
      const empty = timingStats([]);
      return {
        result: {
          task,
          ok: false,
          error: `E_MODEL_LOAD_FAILED: ${String(e)}`,
          initMs: 0,
          perImage: empty,
          facesFound: 0,
          imagesWithFaces: 0,
        },
        perImage: [],
      };
    }
    const initMs = performance.now() - t0;
    const ms: number[] = [];
    const perImage: (FaceSummary | LandmarkSummary)[] = [];
    try {
      for (const blob of blobs) {
        const canvas = await to512(blob);
        const t1 = performance.now();
        perImage.push(run(canvas));
        ms.push(performance.now() - t1);
      }
    } finally {
      close();
    }
    return {
      result: {
        task,
        ok: true,
        initMs,
        perImage: timingStats(ms.slice(1)), // first call excluded (warm-up)
        facesFound: perImage.reduce((n, p) => n + p.count, 0),
        imagesWithFaces: perImage.filter((p) => p.count > 0).length,
      },
      perImage,
    };
  },
};

export type FacesApi = typeof api;
Comlink.expose(api);
