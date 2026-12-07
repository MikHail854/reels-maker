/** Rank norm of a trip with a single scored photo (prd 3.15.4: single photo → 0.5). */
export const AESTHETIC_RANK_SINGLE = 0.5; // prd 3.15.4

/** Number of sorted values strictly less than `x` (lower bound). */
function lowerBound(sorted: ReadonlyArray<number>, x: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((sorted[mid] as number) < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Number of sorted values less than or equal to `x` (upper bound). */
function upperBound(sorted: ReadonlyArray<number>, x: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((sorted[mid] as number) <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Per-trip aesthetic normalizer (prd 3.15.4): `aestheticNorm` = percentile rank of the raw LAION
 * score `s` among the trip's photos with a finite `s`, in 0..1:
 * `(countBelow + (countEqual − 1) / 2) / (n − 1)` for n ≥ 2 (lowest → 0, highest → 1, ties get
 * their mean rank); n = 1 → 0.5. Replaces the absolute `clamp((s − 3) / 4, 0, 1)` of prd 3.5.
 *
 * The reference values are sorted once; each lookup is O(log n) (binary search). A score that is
 * not among the references (e.g. an ingest-excluded photo scored for debug) is ranked against
 * them with `countEqual = 0`, clamped to 0..1. Order of `values` does not matter.
 *
 * @param values raw aesthetic scores of the trip's analysed photos; `null`/non-finite ignored
 * @returns `s → aestheticNorm` 0..1; `null` when `s` is `null`/non-finite or the trip has no
 *   finite score
 */
export function aestheticRankNorm(
  values: ReadonlyArray<number | null>,
): (s: number | null) => number | null {
  const sorted = values
    .filter((v): v is number => v !== null && Number.isFinite(v))
    .sort((a, b) => a - b);
  const n = sorted.length;
  return (s) => {
    if (s === null || !Number.isFinite(s) || n === 0) return null;
    if (n === 1) return AESTHETIC_RANK_SINGLE;
    const below = lowerBound(sorted, s);
    const equal = upperBound(sorted, s) - below;
    const rank = (below + (equal - 1) / 2) / (n - 1);
    return Math.min(1, Math.max(0, rank));
  };
}
