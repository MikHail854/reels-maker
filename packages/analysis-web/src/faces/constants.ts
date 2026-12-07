/**
 * Face analysis constants (prd 2.2, 3.2.2, 3.5; T3 decision, planning §3): the MediaPipe Face
 * Detector gives count and boxes, the Face Landmarker runs on an enlarged crop of each face and
 * gives smile / eyesOpen from its blendshapes.
 */

/** Detector score threshold; the T3 spike measured the Detector at 0.5 (`spikes/ml/src/faces.ts`). */
export const FACE_MIN_DETECTION_CONFIDENCE = 0.5;

/**
 * Side of the Landmarker crop as a multiple of the longer side of the face box, centered on the box.
 * T3: the Landmarker on the whole 512 px frame missed every small face the Detector found, so it
 * gets a crop where the face fills ≈ 55% of the width (its own detector then finds it reliably).
 */
export const FACE_CROP_EXPAND = 1.8;

/** The crop is resampled to this square size (up- or downscaled) before the Landmarker. */
export const FACE_CROP_SIZE_PX = 256;

/**
 * Landmarker runs on at most this many faces per image, largest first (cost bound for group shots).
 * `count` and `boxes` still list every detected face; smile / eyesOpen are area-weighted, so the
 * largest faces dominate them anyway.
 */
export const MAX_LANDMARKED_FACES = 5;

/**
 * Landmarker face-detection threshold inside a crop. Lower than the Detector's, because the crop is
 * known to be centered on a face the Detector already accepted.
 */
export const LANDMARKER_MIN_FACE_CONFIDENCE = 0.3;

/**
 * smile / eyesOpen / jawOpen when faces were found but the Landmarker gave no blendshapes for any of
 * them (tiny or profile faces): neutral values, so faceTerm = 0.6 + 0.4·(0.5·0 + 0.5·1) = 0.8
 * (prd 3.15.5); mouth closed (prd 3.16.4).
 */
export const NEUTRAL_EXPRESSION = { smile: 0, eyesOpen: 1, jawOpen: 0 } as const;

// Face identities (prd 3.16.3): SFace embedding of the aligned 112×112 face crop.

/** Identity embeddings are computed for at most this many faces per image, largest first. */
export const MAX_IDENTITY_FACES = 5; // prd 3.16.3

/** Minimum face box area, as a fraction of the frame, for an identity embedding (0.3 %). */
export const FACE_IDENTITY_MIN_AREA = 0.003; // prd 3.16.3

/** Side of the aligned identity crop (SFace input, the ArcFace template size). */
export const FACE_IDENTITY_INPUT_PX = 112; // prd 3.16.3

/**
 * Face Landmarker (478-point mesh) indices of the 5 alignment keypoints, in template order
 * (prd 3.16.3). Anatomical, so a rolled face still maps to the right template point: the subject's
 * right eye / mouth corner appear on the image left in an upright frontal photo, where the
 * template expects point 0 / 3.
 * - eyes: iris centres 468 (subject's right) and 473 (subject's left);
 * - nose tip: 1;
 * - mouth corners: 61 (subject's right) and 291 (subject's left).
 */
export const ALIGNMENT_LANDMARKS = {
  rightEye: 468,
  leftEye: 473,
  noseTip: 1,
  rightMouth: 61,
  leftMouth: 291,
} as const;

/**
 * Eye corners for the eye centres when the mesh has no iris points (468 points): subject's right
 * eye 33 / 133, left eye 362 / 263.
 */
export const EYE_CORNER_LANDMARKS = {
  rightEye: [33, 133],
  leftEye: [362, 263],
} as const;
