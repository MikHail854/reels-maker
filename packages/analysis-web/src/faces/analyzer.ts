/**
 * Face analysis of one tier-2 image (prd 2.2, 3.2.2) over an injected {@link FaceRuntime}:
 * Detector → count + boxes; Landmarker on an enlarged crop of each of the largest faces → smile /
 * eyesOpen. Pure orchestration: the MediaPipe binding lives in `mediapipe.ts` (browser only), tests
 * inject a fake runtime.
 */
import type { Faces, Rect } from '@trip-pack/core';

import { FACE_MIN_DETECTION_CONFIDENCE, MAX_LANDMARKED_FACES } from './constants';
import {
  aggregateExpressions,
  type Blendshapes,
  faceExpression,
  type WeightedExpression,
} from './expression';
import { clipBox, faceCrop, normalizeBox, type PixelBox } from './geometry';

/** A face found by the detector, in pixels of the analyzed image. */
export type DetectedFace = { readonly box: PixelBox; readonly score: number };

/** Anything with a pixel size (the runtime decides the concrete image type). */
export type SizedImage = { readonly width: number; readonly height: number };

/** The face models of one worker. `Img` is the runtime's image type. */
export interface FaceRuntime<Img extends SizedImage> {
  /** All faces in `image` (pixel boxes of `image`). */
  detect(image: Img): ReadonlyArray<DetectedFace>;
  /**
   * Blendshapes of the face in the `crop` region of `image` (resampled to a square by the runtime),
   * or null when the Landmarker finds no face there.
   */
  blendshapes(image: Img, crop: PixelBox): Blendshapes | null;
  /** Frees the models. */
  close(): void;
}

type Found = { readonly px: PixelBox; readonly rect: Rect; readonly area: number };

/** Largest first; ties by position, so the box order is deterministic. */
function byAreaDesc(a: Found, b: Found): number {
  return b.area - a.area || a.rect.y - b.rect.y || a.rect.x - b.rect.x;
}

function found(image: SizedImage, faces: ReadonlyArray<DetectedFace>): Found[] {
  const out: Found[] = [];
  for (const face of faces) {
    if (!(face.score >= FACE_MIN_DETECTION_CONFIDENCE)) continue;
    const px = clipBox(face.box, image.width, image.height);
    if (px === null) continue;
    out.push({ px, rect: normalizeBox(px, image.width, image.height), area: px.w * px.h });
  }
  return out.sort(byAreaDesc);
}

/**
 * Faces of an upright tier-2 image (prd 2.2, 3.2.2): `count` and `boxes` (normalized, largest
 * first) from the detector; smile / eyesOpen as the area-weighted mean over the
 * {@link MAX_LANDMARKED_FACES} largest faces that the Landmarker could read (neutral when none).
 * No face → `{ count: 0, boxes: [], smile: 0, eyesOpen: 0 }` (prd 2.2: meaningful only if count > 0).
 */
export function analyzeFaces<Img extends SizedImage>(runtime: FaceRuntime<Img>, image: Img): Faces {
  const faces = found(image, runtime.detect(image));
  if (faces.length === 0) return { count: 0, boxes: [], smile: 0, eyesOpen: 0 };
  const read: WeightedExpression[] = [];
  for (const face of faces.slice(0, MAX_LANDMARKED_FACES)) {
    const shapes = runtime.blendshapes(image, faceCrop(face.px, image.width, image.height));
    if (shapes !== null) read.push({ ...faceExpression(shapes), weight: face.area });
  }
  return {
    count: faces.length,
    boxes: faces.map((f) => f.rect),
    ...aggregateExpressions(read),
  };
}
