import type { Faces, ItemFeatures } from '../types/features';

/** Quality weight of the sharpness metric (`subjectSharpNorm` since prd 3.15.2). */
export const QUALITY_WEIGHT_SHARPNESS = 0.25; // prd 3.5, 3.15.2
/** Quality weight of `exposure`. */
export const QUALITY_WEIGHT_EXPOSURE = 0.15; // prd 3.5
/** Quality weight of `colorfulness`. */
export const QUALITY_WEIGHT_COLORFULNESS = 0.1; // prd 3.5
/** Quality weight of `aesthetic`. */
export const QUALITY_WEIGHT_AESTHETIC = 0.3; // prd 3.5
/** Quality weight of the face term. */
export const QUALITY_WEIGHT_FACE = 0.2; // prd 3.5

/** Raw LAION score mapped to aesthetic 0 (prd 3.5: `clamp((s − 3) / 4, 0, 1)`). */
export const AESTHETIC_LEGACY_OFFSET = 3; // prd 3.5
/** Raw LAION score range mapped onto 0..1 (prd 3.5). */
export const AESTHETIC_LEGACY_RANGE = 4; // prd 3.5

/** Quality of a photo with no available metric (documented fallback, not a PRD number). */
export const QUALITY_NO_METRICS = 0;

/**
 * Aesthetic 0..1 from the raw LAION V1 score `s` stored in `ItemFeatures.aesthetic`
 * (prd 3.5, 3.15.1): `clamp((s − 3) / 4, 0, 1)`. The one place core maps the raw score
 * (until the per-trip percentile of prd 3.15.4 replaces it).
 *
 * @param raw raw aesthetic score (≈ 1..10) or `null` when unavailable
 * @returns 0..1, or `null` when `raw` is `null` or not finite
 */
export function aestheticLegacyNorm(raw: number | null): number | null {
  if (raw === null || !Number.isFinite(raw)) return null;
  return Math.min(1, Math.max(0, (raw - AESTHETIC_LEGACY_OFFSET) / AESTHETIC_LEGACY_RANGE));
}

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
 * The sharpness metric is `subjectSharpNorm` (prd 3.15.2), replacing the P95 `sharpnessNorm`.
 *
 * @param features analysis features of the photo
 * @param subjectSharpNormValue `subjectSharpNorm` of the photo 0..1 (see `subjectSharpNorm`),
 *   `null` if unknown
 * @returns quality 0..1; {@link QUALITY_NO_METRICS} when no metric is available
 */
export function qualityScore(features: ItemFeatures, subjectSharpNormValue: number | null): number {
  const terms: ReadonlyArray<readonly [number, number | null]> = [
    [QUALITY_WEIGHT_SHARPNESS, subjectSharpNormValue],
    [QUALITY_WEIGHT_EXPOSURE, features.exposure],
    [QUALITY_WEIGHT_COLORFULNESS, features.colorfulness],
    [QUALITY_WEIGHT_AESTHETIC, aestheticLegacyNorm(features.aesthetic)],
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
