/** MediaPipe Tasks Vision helpers (worker-side). WASM and models are served from our origin. */
import { FaceDetector, FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import type { FaceSummary } from './types';

const WASM_BASE = '/mediapipe';
export const DETECTOR_MODEL = '/models/mediapipe/blaze_face_short_range.tflite';
export const LANDMARKER_MODEL = '/models/mediapipe/face_landmarker.task';

/** Module workers cannot importScripts → use the ES-module build of the wasm loader. */
async function fileset(): Promise<Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>> {
  return FilesetResolver.forVisionTasks(WASM_BASE, true);
}

export async function createDetector(): Promise<FaceDetector> {
  return FaceDetector.createFromOptions(await fileset(), {
    baseOptions: { modelAssetPath: DETECTOR_MODEL, delegate: 'CPU' },
    runningMode: 'IMAGE',
    minDetectionConfidence: 0.5,
  });
}

export async function createLandmarker(): Promise<FaceLandmarker> {
  return FaceLandmarker.createFromOptions(await fileset(), {
    baseOptions: { modelAssetPath: LANDMARKER_MODEL, delegate: 'CPU' },
    runningMode: 'IMAGE',
    numFaces: 5,
    outputFaceBlendshapes: true,
  });
}

/** Detector → count + largest box area as a fraction of the frame (prd 3.3 rule 5). */
export function detectSummary(det: FaceDetector, img: OffscreenCanvas): FaceSummary {
  const res = det.detect(img);
  let maxBoxArea = 0;
  for (const d of res.detections) {
    const b = d.boundingBox;
    if (b) maxBoxArea = Math.max(maxBoxArea, (b.width * b.height) / (img.width * img.height));
  }
  return { count: res.detections.length, maxBoxArea };
}

export type LandmarkSummary = FaceSummary & { readonly smile: number; readonly eyesOpen: number };

/** Landmarker → box from landmark extents, smile = mean(mouthSmileL/R), eyesOpen = 1 − mean(eyeBlinkL/R). */
export function landmarkSummary(lm: FaceLandmarker, img: OffscreenCanvas): LandmarkSummary {
  const res = lm.detect(img);
  let maxBoxArea = 0;
  let smile = 0;
  let eyesOpen = 0;
  res.faceLandmarks.forEach((points, i) => {
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const area = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
    if (area < maxBoxArea) return;
    maxBoxArea = area;
    const score = (name: string): number =>
      res.faceBlendshapes[i]?.categories.find((c) => c.categoryName === name)?.score ?? 0;
    smile = (score('mouthSmileLeft') + score('mouthSmileRight')) / 2;
    eyesOpen = 1 - (score('eyeBlinkLeft') + score('eyeBlinkRight')) / 2;
  });
  return { count: res.faceLandmarks.length, maxBoxArea, smile, eyesOpen };
}
