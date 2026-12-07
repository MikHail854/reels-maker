/**
 * Face analysis of one tier-2 image (prd 2.2, 3.2.2, 3.16.3) over an injected {@link FaceRuntime}
 * and an optional {@link FaceIdentifier}: Detector → count + boxes; Landmarker on an enlarged crop
 * of each of the largest faces → smile / eyesOpen / jawOpen + 5 alignment keypoints; the identity
 * model on the aligned crop of each large enough face → identity embedding. Pure orchestration: the
 * MediaPipe binding lives in `mediapipe.ts`, the SFace binding in `sface.ts` (browser only), tests
 * inject fakes.
 */
import type { Faces, Rect } from '@trip-pack/core';

import {
  type Affine,
  type AlignmentKeypoints,
  identityVector,
  similarityTransform,
} from './alignment';
import {
  FACE_IDENTITY_MIN_AREA,
  FACE_MIN_DETECTION_CONFIDENCE,
  MAX_IDENTITY_FACES,
  MAX_LANDMARKED_FACES,
} from './constants';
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

/** What the Landmarker read from one face crop. */
export type FaceReading = {
  readonly blendshapes: Blendshapes;
  /** The 5 alignment keypoints in pixels of the analyzed image; null when the mesh lacks them. */
  readonly keypoints: AlignmentKeypoints | null;
};

/** The MediaPipe face models of one worker. `Img` is the runtime's image type. */
export interface FaceRuntime<Img extends SizedImage> {
  /** All faces in `image` (pixel boxes of `image`). */
  detect(image: Img): ReadonlyArray<DetectedFace>;
  /**
   * Blendshapes and alignment keypoints of the face in the `crop` region of `image` (resampled to
   * a square by the runtime), or null when the Landmarker finds no face there.
   */
  landmarks(image: Img, crop: PixelBox): FaceReading | null;
  /** Frees the models. */
  close(): void;
}

/** The face identity model of one worker (prd 3.16.3). */
export interface FaceIdentifier<Img extends SizedImage> {
  /** Embedding dimension (128 for SFace). */
  readonly dim: number;
  /**
   * Raw (not normalised) identity embedding of the face aligned by `toTemplate` (pixels of `image`
   * → pixels of the 112×112 template crop).
   */
  embed(image: Img, toTemplate: Affine): Promise<Float32Array>;
  /** Frees the model. */
  close(): void;
}

/** Faces of an image without any face (prd 2.2: expression values 0). */
export const NO_FACES: Faces = Object.freeze({
  count: 0,
  boxes: [],
  smile: 0,
  eyesOpen: 0,
  jawOpen: 0,
  identities: [],
});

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

/** Identity of one landmarked face, or null when it is too small or cannot be aligned. */
async function identityOf<Img extends SizedImage>(
  identifier: FaceIdentifier<Img>,
  image: Img,
  face: Found,
  keypoints: AlignmentKeypoints | null,
): Promise<number[] | null> {
  if (face.rect.w * face.rect.h < FACE_IDENTITY_MIN_AREA || keypoints === null) return null;
  const toTemplate = similarityTransform(keypoints);
  if (toTemplate === null) return null;
  return identityVector(await identifier.embed(image, toTemplate), identifier.dim);
}

/**
 * Faces of an upright tier-2 image (prd 2.2, 3.2.2, 3.16.3, 3.16.4): `count` and `boxes`
 * (normalized, largest first) from the detector; smile / eyesOpen / jawOpen as the area-weighted
 * mean over the {@link MAX_LANDMARKED_FACES} largest faces that the Landmarker could read (neutral
 * when none); `identities` aligned with `boxes`: an L2-normalised embedding for each of the
 * {@link MAX_IDENTITY_FACES} largest faces with box area ≥ {@link FACE_IDENTITY_MIN_AREA} of the
 * frame that could be aligned, null for every other face or without `identifier`.
 * No face → {@link NO_FACES}.
 *
 * @param identifier the identity model; null when unavailable (prd 3.16.3: identities all null)
 */
export async function analyzeFaces<Img extends SizedImage>(
  runtime: FaceRuntime<Img>,
  image: Img,
  identifier: FaceIdentifier<Img> | null = null,
): Promise<Faces> {
  const faces = found(image, runtime.detect(image));
  if (faces.length === 0) return NO_FACES;
  const read: WeightedExpression[] = [];
  const identities: Array<number[] | null> = faces.map(() => null);
  for (const [i, face] of faces.slice(0, MAX_LANDMARKED_FACES).entries()) {
    const reading = runtime.landmarks(image, faceCrop(face.px, image.width, image.height));
    if (reading === null) continue;
    read.push({ ...faceExpression(reading.blendshapes), weight: face.area });
    if (identifier !== null && i < MAX_IDENTITY_FACES) {
      identities[i] = await identityOf(identifier, image, face, reading.keypoints);
    }
  }
  return {
    count: faces.length,
    boxes: faces.map((f) => f.rect),
    ...aggregateExpressions(read),
    identities,
  };
}
