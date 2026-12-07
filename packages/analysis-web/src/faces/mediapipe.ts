/**
 * {@link FaceRuntime} on MediaPipe Tasks Vision (Apache-2.0), worker-side, browser only.
 *
 * - Face Detector (BlazeFace full-range) for count/boxes and Face Landmarker (blendshapes + the 5
 *   alignment keypoints of the identity model, prd 3.16.3) on face crops — T3 decision (planning §3):
 *   the Landmarker alone missed every small face.
 * - CPU delegate (XNNPACK), as measured in T3; IMAGE running mode.
 * - The wasm comes from `wasmBaseUrl` (same origin, ES-module loader for module workers); the model
 *   bytes are loaded and sha256-verified by `loadFaceModels` and handed over as buffers, so MediaPipe
 *   never fetches a model itself.
 */
import { FaceDetector, FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';

import type { FaceModelBytes } from '../models';
import { keypointsFromLandmarks } from './alignment';
import type { DetectedFace, FaceReading, FaceRuntime } from './analyzer';
import {
  FACE_CROP_SIZE_PX,
  FACE_MIN_DETECTION_CONFIDENCE,
  LANDMARKER_MIN_FACE_CONFIDENCE,
} from './constants';
import type { PixelBox } from './geometry';

/** Images the MediaPipe runtime accepts. */
export type FaceImage = ImageBitmap | OffscreenCanvas;

function cropCanvas(): OffscreenCanvasRenderingContext2D {
  const canvas = new OffscreenCanvas(FACE_CROP_SIZE_PX, FACE_CROP_SIZE_PX);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}

type Fileset = Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;

/**
 * The fileset for one task. MediaPipe clears the global `ModuleFactory` after creating a task, and a
 * module worker loads the wasm loader with `import()`, which runs a URL only once: a second task with
 * the same loader URL fails with "ModuleFactory not set". A per-task query makes it a new module.
 */
function filesetFor(fileset: Fileset, task: string): Fileset {
  const sep = fileset.wasmLoaderPath.includes('?') ? '&' : '?';
  return { ...fileset, wasmLoaderPath: `${fileset.wasmLoaderPath}${sep}task=${task}` };
}

/** Options of {@link createMediaPipeFaceRuntime}. */
export type MediaPipeFaceOptions = {
  /** URL of the Tasks Vision wasm folder (same origin). */
  readonly wasmBaseUrl: string;
  /**
   * ES-module wasm loader; required in module workers (no `importScripts`), default true. The
   * classic loader (false) is for a window (tests, measurements).
   */
  readonly moduleLoader?: boolean;
};

async function createModels(
  options: MediaPipeFaceOptions,
  bytes: FaceModelBytes,
): Promise<{ detector: FaceDetector; landmarker: FaceLandmarker }> {
  const fileset = await FilesetResolver.forVisionTasks(
    options.wasmBaseUrl.replace(/\/+$/, ''),
    options.moduleLoader ?? true,
  );
  const detector = await FaceDetector.createFromOptions(filesetFor(fileset, 'detector'), {
    baseOptions: { modelAssetBuffer: bytes.detector, delegate: 'CPU' },
    runningMode: 'IMAGE',
    minDetectionConfidence: FACE_MIN_DETECTION_CONFIDENCE,
  });
  try {
    const landmarker = await FaceLandmarker.createFromOptions(filesetFor(fileset, 'landmarker'), {
      baseOptions: { modelAssetBuffer: bytes.landmarker, delegate: 'CPU' },
      runningMode: 'IMAGE',
      numFaces: 1,
      minFaceDetectionConfidence: LANDMARKER_MIN_FACE_CONFIDENCE,
      outputFaceBlendshapes: true,
    });
    return { detector, landmarker };
  } catch (error) {
    detector.close();
    throw error;
  }
}

/** Creates the MediaPipe face runtime; throws when the wasm or a model cannot be initialized. */
export async function createMediaPipeFaceRuntime(
  options: MediaPipeFaceOptions,
  bytes: FaceModelBytes,
): Promise<FaceRuntime<FaceImage>> {
  const { detector, landmarker } = await createModels(options, bytes);
  const ctx = cropCanvas();
  return {
    detect(image): DetectedFace[] {
      return detector.detect(image).detections.flatMap((d) => {
        const b = d.boundingBox;
        if (!b) return [];
        const box = { x: b.originX, y: b.originY, w: b.width, h: b.height };
        // A detection without categories has no score: 0 puts it below the threshold, so
        // analyzeFaces drops it (MediaPipe always fills one category; this is defensive).
        return [{ box, score: d.categories[0]?.score ?? 0 }];
      });
    },
    landmarks(image, crop: PixelBox): FaceReading | null {
      ctx.clearRect(0, 0, FACE_CROP_SIZE_PX, FACE_CROP_SIZE_PX);
      ctx.drawImage(
        image,
        crop.x,
        crop.y,
        crop.w,
        crop.h,
        0,
        0,
        FACE_CROP_SIZE_PX,
        FACE_CROP_SIZE_PX,
      );
      const result = landmarker.detect(ctx.canvas);
      const categories = result.faceBlendshapes[0]?.categories;
      if (!categories) return null;
      const mesh = result.faceLandmarks[0];
      return {
        blendshapes: Object.fromEntries(categories.map((c) => [c.categoryName, c.score])),
        // Landmarks are normalized to the square crop canvas, i.e. to `crop` (prd 3.16.3).
        keypoints: mesh ? keypointsFromLandmarks(mesh, crop) : null,
      };
    },
    close() {
      detector.close();
      landmarker.close();
    },
  };
}

/**
 * Puts RGBA pixels onto a canvas the runtime can read (no copy when the buffer is a plain
 * ArrayBuffer; a SharedArrayBuffer view is copied, `ImageData` rejects it).
 *
 * @throws Error when `data` does not hold exactly `width × height × 4` bytes (bad input: the
 *   worker returns `faces = null` for that item only)
 */
export function pixelsToCanvas(pixels: {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}): OffscreenCanvas {
  const { width, height } = pixels;
  if (!(width > 0 && height > 0) || pixels.data.length !== width * height * 4) {
    throw new Error(
      `invalid RGBA pixels: ${String(pixels.data.length)} bytes for ${String(width)}x${String(height)}`,
    );
  }
  const data =
    pixels.data.buffer instanceof ArrayBuffer
      ? (pixels.data as Uint8ClampedArray<ArrayBuffer>)
      : new Uint8ClampedArray(pixels.data);
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  ctx.putImageData(new ImageData(data, width, height), 0, 0);
  return canvas;
}
