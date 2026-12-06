/** Percentile of trip sharpness used as the normalization reference. */
export const SHARPNESS_REFERENCE_PERCENTILE = 0.95; // prd 3.3 (P95)

/**
 * P95 of raw sharpness over all photos of the trip (prd 3.3), nearest-rank method:
 * values sorted ascending, result = value at 1-based rank `ceil(0.95 · n)`.
 * `null` and non-finite values (photos without tier-2 metrics) are ignored.
 *
 * @param values raw sharpness (variance of Laplacian) per photo
 * @returns the reference sharpness, or `null` when no value is available
 */
export function sharpnessP95(values: ReadonlyArray<number | null>): number | null {
  const sorted = values
    .filter((v): v is number => v !== null && Number.isFinite(v))
    .sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const rank = Math.ceil(SHARPNESS_REFERENCE_PERCENTILE * sorted.length);
  return sorted[Math.max(0, rank - 1)] ?? null;
}

/**
 * `sharpnessNorm = min(1, sharpness / P95)` in 0..1 (prd 3.3).
 *
 * Edge cases:
 * - `sharpness` is `null` (tier 2 not run) or `p95` is `null` (no reference) → `null`;
 *   callers treat it as "metric unavailable", never as 0.
 * - `p95 ≤ 0` (every photo of the trip has zero sharpness) → `1`: there is no relative
 *   measure, so nothing is flagged blurry as an artefact of a degenerate set.
 *
 * @param sharpness raw sharpness of the photo
 * @param p95 result of {@link sharpnessP95} over the trip
 */
export function sharpnessNorm(sharpness: number | null, p95: number | null): number | null {
  if (sharpness === null || p95 === null) return null;
  if (p95 <= 0) return 1;
  return Math.min(1, Math.max(0, sharpness / p95));
}
