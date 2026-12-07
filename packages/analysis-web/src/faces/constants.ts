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
 * smile / eyesOpen when faces were found but the Landmarker gave no blendshapes for any of them
 * (tiny or profile faces): neutral values, so faceTerm = 0.6 + 0.4·(0.5·0 + 0.5·1) = 0.8 (prd 3.15.5).
 */
export const NEUTRAL_EXPRESSION = { smile: 0, eyesOpen: 1 } as const;
