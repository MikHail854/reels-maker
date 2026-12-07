import type { Faces, ItemFeatures } from '../types/features';

/** Quality weight of the sharpness metric (`subjectSharpNorm` since prd 3.15.2). */
export const QUALITY_WEIGHT_SHARPNESS = 0.25; // prd 3.5, 3.15.2
/** Quality weight of `exposure`. */
export const QUALITY_WEIGHT_EXPOSURE = 0.15; // prd 3.5
/** Quality weight of `colorfulness`. */
export const QUALITY_WEIGHT_COLORFULNESS = 0.1; // prd 3.5
/** Quality weight of the per-trip aesthetic rank (prd 3.15.4: 0.30 → 0.20). */
export const QUALITY_WEIGHT_AESTHETIC = 0.2; // prd 3.5, 3.15.4
/** Quality weight of the face term. */
export const QUALITY_WEIGHT_FACE = 0.2; // prd 3.5
/** Floor of the face term: a photo with faces never gets a face term below this (prd 3.15.5). */
export const FACE_TERM_FLOOR = 0.6; // prd 3.15.5

/** Quality of a photo with no available metric (documented fallback, not a PRD number). */
export const QUALITY_NO_METRICS = 0;

/**
 * Face term of the quality score (prd 3.15.5, replaces the 3.5 formula):
 * `0.6 + 0.4·(0.5·smile + 0.5·eyesOpen)` in 0.6..1 — people are a bonus, a closed-eyes or
 * neutral face no longer drags the photo down.
 *
 * @returns `null` (term skipped, weight 0) when `faces` is `null` (face model failed or tier 2
 *   not run, prd 3.2.6) or no face was found
 */
export function faceTerm(faces: Faces | null): number | null {
  if (faces === null || faces.count <= 0) return null;
  return FACE_TERM_FLOOR + (1 - FACE_TERM_FLOOR) * (0.5 * faces.smile + 0.5 * faces.eyesOpen);
}

/**
 * Quality score of a photo in 0..1 (prd 3.5): `Σ w·m / Σ w` over available metrics.
 * A metric that is `null` (tier 2 not run, model failed — prd 3.2.6) is skipped together with
 * its weight, so the remaining weights are renormalized.
 *
 * The sharpness metric is `subjectSharpNorm` (prd 3.15.2), replacing the P95 `sharpnessNorm`; the
 * aesthetic metric is the per-trip rank `aestheticNorm` (prd 3.15.4), so `features.aesthetic`
 * (raw score) is not read here.
 *
 * @param features analysis features of the photo
 * @param subjectSharpNormValue `subjectSharpNorm` of the photo 0..1 (see `subjectSharpNorm`),
 *   `null` if unknown
 * @param aestheticNormValue `aestheticNorm` of the photo 0..1 (see `aestheticRankNorm`), `null`
 *   if unknown
 * @returns quality 0..1; {@link QUALITY_NO_METRICS} when no metric is available
 */
export function qualityScore(
  features: ItemFeatures,
  subjectSharpNormValue: number | null,
  aestheticNormValue: number | null,
): number {
  const terms: ReadonlyArray<readonly [number, number | null]> = [
    [QUALITY_WEIGHT_SHARPNESS, subjectSharpNormValue],
    [QUALITY_WEIGHT_EXPOSURE, features.exposure],
    [QUALITY_WEIGHT_COLORFULNESS, features.colorfulness],
    [QUALITY_WEIGHT_AESTHETIC, aestheticNormValue],
    [QUALITY_WEIGHT_FACE, faceTerm(features.faces)],
  ];
  let weighted = 0;
  let weightSum = 0;
  for (const [weight, metric] of terms) {
    if (metric === null || !Number.isFinite(metric)) continue;
    weighted += weight * metric;
    weightSum += weight;
  }
  if (weightSum === 0) return QUALITY_NO_METRICS;
  return Math.min(1, Math.max(0, weighted / weightSum));
}
