import type { Faces, ItemFeatures } from '../types/features';

/** Quality weight of `sharpnessNorm`. */
export const QUALITY_WEIGHT_SHARPNESS = 0.25; // prd 3.5
/** Quality weight of `exposure`. */
export const QUALITY_WEIGHT_EXPOSURE = 0.15; // prd 3.5
/** Quality weight of `colorfulness`. */
export const QUALITY_WEIGHT_COLORFULNESS = 0.1; // prd 3.5
/** Quality weight of `aesthetic`. */
export const QUALITY_WEIGHT_AESTHETIC = 0.3; // prd 3.5
/** Quality weight of the face term. */
export const QUALITY_WEIGHT_FACE = 0.2; // prd 3.5

/** Quality of a photo with no available metric (documented fallback, not a PRD number). */
export const QUALITY_NO_METRICS = 0;

/**
 * Face term of the quality score (prd 3.5): `(0.5 + 0.5·smile) × eyesOpen` in 0..1.
 *
 * @returns `null` (term skipped, weight 0) when `faces` is `null` (face model failed or tier 2
 *   not run, prd 3.2.6) or no face was found
 */
export function faceTerm(faces: Faces | null): number | null {
  if (faces === null || faces.count <= 0) return null;
  return (0.5 + 0.5 * faces.smile) * faces.eyesOpen;
}

/**
 * Quality score of a photo in 0..1 (prd 3.5): `Σ w·m / Σ w` over available metrics.
 * A metric that is `null` (tier 2 not run, model failed — prd 3.2.6) is skipped together with
 * its weight, so the remaining weights are renormalized.
 *
 * @param features analysis features of the photo
 * @param sharpnessNormValue `sharpnessNorm` of the photo (see `sharpnessNorm`), `null` if unknown
 * @returns quality 0..1; {@link QUALITY_NO_METRICS} when no metric is available
 */
export function qualityScore(features: ItemFeatures, sharpnessNormValue: number | null): number {
  const terms: ReadonlyArray<readonly [number, number | null]> = [
    [QUALITY_WEIGHT_SHARPNESS, sharpnessNormValue],
    [QUALITY_WEIGHT_EXPOSURE, features.exposure],
    [QUALITY_WEIGHT_COLORFULNESS, features.colorfulness],
    [QUALITY_WEIGHT_AESTHETIC, features.aesthetic],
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
