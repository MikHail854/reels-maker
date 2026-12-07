/**
 * Face alignment for the identity model (pure; prd 3.16.3): the 5 Face Landmarker keypoints (eye
 * centres, nose tip, mouth corners) → least-squares similarity transform onto the standard ArcFace
 * 112×112 template → the 2D-canvas matrix that draws the aligned crop; the crop's RGBA pixels →
 * the SFace input tensor.
 *
 * Same alignment as OpenCV `FaceRecognizerSF::alignCrop` (the reference of the OpenCV Zoo SFace
 * model): template points below, least-squares similarity (Umeyama, no reflection), bilinear warp.
 * Input format (OpenCV `FaceRecognizerSF::feature`: `blobFromImage(aligned, 1, 112×112, 0,
 * swapRB = true)` on a BGR image): **RGB, 0..255, NCHW**; the graph normalises internally
 * (`(x − 127.5) · 0.0078125`).
 */
import { ALIGNMENT_LANDMARKS, EYE_CORNER_LANDMARKS, FACE_IDENTITY_INPUT_PX } from './constants';
import type { PixelBox } from './geometry';

/** A point in pixels (top-left origin). */
export type Point = { readonly x: number; readonly y: number };

/**
 * The 5 alignment keypoints in template order: subject's right eye, left eye, nose tip, right
 * mouth corner, left mouth corner (image left → right in an upright frontal face).
 */
export type AlignmentKeypoints = readonly [Point, Point, Point, Point, Point];

/**
 * 2D affine transform in canvas order (`ctx.setTransform(a, b, c, d, e, f)`):
 * `x' = a·x + c·y + e`, `y' = b·x + d·y + f`.
 */
export type Affine = {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
};

/** Standard ArcFace 5-point template for a 112×112 crop (insightface; OpenCV `alignCrop`). */
export const ARCFACE_TEMPLATE_112: AlignmentKeypoints = [
  { x: 38.2946, y: 51.6963 },
  { x: 73.5318, y: 51.5014 },
  { x: 56.0252, y: 71.7366 },
  { x: 41.5493, y: 92.3655 },
  { x: 70.7299, y: 92.2041 },
];

/** Below this mean squared spread (px²) the keypoints are degenerate (all in one spot). */
const MIN_KEYPOINT_SPREAD_PX2 = 1e-6;

function mean(points: ReadonlyArray<Point>): Point {
  const n = points.length;
  return {
    x: points.reduce((s, p) => s + p.x, 0) / n,
    y: points.reduce((s, p) => s + p.y, 0) / n,
  };
}

/**
 * Least-squares similarity transform (rotation, uniform scale, translation; no reflection) that
 * maps `src` onto `dst` — the 2D closed form of Umeyama's method: with demeaned points P, Q,
 * `s·cos θ = Σ(P·Q) / Σ|P|²`, `s·sin θ = Σ(P × Q) / Σ|P|²`. Null when `src` is degenerate or a
 * value is not finite.
 *
 * @param src keypoints in image pixels
 * @param dst template points (default {@link ARCFACE_TEMPLATE_112})
 */
export function similarityTransform(
  src: ReadonlyArray<Point>,
  dst: ReadonlyArray<Point> = ARCFACE_TEMPLATE_112,
): Affine | null {
  if (src.length !== dst.length || src.length < 2) return null;
  if (!src.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) return null;
  const ps = mean(src);
  const pd = mean(dst);
  let spread = 0;
  let dotSum = 0;
  let crossSum = 0;
  src.forEach((p, i) => {
    const q = dst[i] ?? pd;
    const px = p.x - ps.x;
    const py = p.y - ps.y;
    const qx = q.x - pd.x;
    const qy = q.y - pd.y;
    spread += px * px + py * py;
    dotSum += px * qx + py * qy;
    crossSum += px * qy - py * qx;
  });
  if (!(spread / src.length > MIN_KEYPOINT_SPREAD_PX2)) return null;
  const sc = dotSum / spread; // s·cos θ
  const ss = crossSum / spread; // s·sin θ
  if (sc === 0 && ss === 0) return null;
  return {
    a: sc,
    b: ss,
    c: -ss,
    d: sc,
    e: pd.x - (sc * ps.x - ss * ps.y),
    f: pd.y - (ss * ps.x + sc * ps.y),
  };
}

/** `t` applied to `p`. */
export function applyAffine(t: Affine, p: Point): Point {
  return { x: t.a * p.x + t.c * p.y + t.e, y: t.b * p.x + t.d * p.y + t.f };
}

/** A Face Landmarker landmark, normalized to the image it ran on (0..1). */
export type NormalizedLandmark = { readonly x: number; readonly y: number };

function midpoint(a: NormalizedLandmark | undefined, b: NormalizedLandmark | undefined) {
  return a && b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : undefined;
}

/**
 * The 5 alignment keypoints in pixels of the analyzed image, from the landmarks of the Landmarker
 * run on the square `crop` (landmarks normalized to the crop). Eye centres are the iris centres,
 * or the eye-corner midpoints when the mesh has no iris points. Null when a keypoint is missing.
 */
export function keypointsFromLandmarks(
  landmarks: ReadonlyArray<NormalizedLandmark>,
  crop: PixelBox,
): AlignmentKeypoints | null {
  const L = ALIGNMENT_LANDMARKS;
  const at = (i: number): NormalizedLandmark | undefined => landmarks[i];
  const corners = EYE_CORNER_LANDMARKS;
  const normalized = [
    at(L.rightEye) ?? midpoint(at(corners.rightEye[0]), at(corners.rightEye[1])),
    at(L.leftEye) ?? midpoint(at(corners.leftEye[0]), at(corners.leftEye[1])),
    at(L.noseTip),
    at(L.rightMouth),
    at(L.leftMouth),
  ];
  const points: Point[] = [];
  for (const p of normalized) {
    if (p === undefined || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    points.push({ x: crop.x + p.x * crop.w, y: crop.y + p.y * crop.h });
  }
  return points as unknown as AlignmentKeypoints;
}

/**
 * SFace input tensor data (1×3×112×112, RGB planes, values 0..255) of the aligned crop's RGBA
 * pixels; alpha is ignored.
 *
 * @throws Error when `rgba` is not 112×112×4 bytes (caller bug)
 */
export function identityInput(rgba: ArrayLike<number>): Float32Array {
  const plane = FACE_IDENTITY_INPUT_PX * FACE_IDENTITY_INPUT_PX;
  if (rgba.length !== plane * 4) {
    throw new Error(`identity crop must be ${String(plane * 4)} RGBA bytes`);
  }
  const out = new Float32Array(plane * 3);
  for (let i = 0; i < plane; i++) {
    out[i] = rgba[i * 4] ?? 0;
    out[plane + i] = rgba[i * 4 + 1] ?? 0;
    out[2 * plane + i] = rgba[i * 4 + 2] ?? 0;
  }
  return out;
}

/**
 * The stored identity (prd 3.16.3): the raw embedding L2-normalised, as plain numbers; null when it
 * has the wrong dimension, a non-finite value or zero length (a broken runtime must not produce a
 * cluster key).
 */
export function identityVector(raw: ArrayLike<number>, dim: number): number[] | null {
  if (raw.length !== dim) return null;
  let sum = 0;
  for (let i = 0; i < raw.length; i++) {
    const v = raw[i] ?? Number.NaN;
    if (!Number.isFinite(v)) return null;
    sum += v * v;
  }
  if (!(sum > 0)) return null;
  const inv = 1 / Math.sqrt(sum);
  return Array.from({ length: dim }, (_, i) => Math.fround((raw[i] ?? 0) * inv));
}
