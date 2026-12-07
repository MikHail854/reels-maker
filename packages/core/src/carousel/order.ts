/**
 * Slide order "strong start and end" (prd 3.16.6, replaces prd 3.7.4 and prd 3.7b.7): the cover
 * first, the strongest remaining slide last, and the middle filled greedily for strength, a
 * people/scene contrast and a smooth colour flow, never putting two near-identical slides side by
 * side while another slide is available. User reordering (`slideOrder` overrides) is applied later
 * by `applyOverrides` and still wins.
 */
import { type CarouselCandidate, compareCover, coverScore, pickCover, similarity } from './select';

/** Weight of the slide strength (cover score) in the middle-slot score. */
export const ORDER_WEIGHT_STRENGTH = 0.5; // prd 3.16.6
/** Weight of the people/scene contrast with the previous slide. */
export const ORDER_WEIGHT_CONTRAST = 0.3; // prd 3.16.6
/** Weight of the colour flow from the previous slide. */
export const ORDER_WEIGHT_COLOR = 0.2; // prd 3.16.6
/**
 * A middle candidate with `similarity` (embedding cosine, dHash fallback) at or above this to the
 * previous slide is skipped while a less similar one remains.
 */
export const ORDER_MAX_ADJACENT_SIMILARITY = 0.8; // prd 3.16.6
/** `colorFlow` when either histogram is missing or their lengths differ (neutral). */
export const ORDER_NEUTRAL_COLOR_FLOW = 0.5; // prd 3.16.6 (main-session decision)

/** Slide group for the contrast term: `people` vs scene (any other kind or `null`). */
function isPeople(c: CarouselCandidate): boolean {
  return c.kind === 'people';
}

/**
 * Colour flow 0..1 (prd 3.16.6): `1 − min(1, L1(prev.hist, c.hist) / 2)` over the normalized
 * 3.2.1 colour histograms (L1 in 0..2); {@link ORDER_NEUTRAL_COLOR_FLOW} when either histogram is
 * `null` or the lengths differ.
 */
export function colorFlow(prev: CarouselCandidate, c: CarouselCandidate): number {
  const a = prev.hist;
  const b = c.hist;
  if (a === null || b === null || a.length !== b.length) return ORDER_NEUTRAL_COLOR_FLOW;
  let l1 = 0;
  for (let i = 0; i < a.length; i++) l1 += Math.abs((a[i] as number) - (b[i] as number));
  return 1 - Math.min(1, l1 / 2);
}

/**
 * Middle-slot score (prd 3.16.6): `0.5·strength + 0.3·contrast + 0.2·colorFlow`, where
 * `strength` = cover score, `contrast` = 1 when the people/scene group differs from `prev`.
 */
export function orderScore(prev: CarouselCandidate, c: CarouselCandidate): number {
  const contrast = isPeople(prev) !== isPeople(c) ? 1 : 0;
  return (
    ORDER_WEIGHT_STRENGTH * coverScore(c) +
    ORDER_WEIGHT_CONTRAST * contrast +
    ORDER_WEIGHT_COLOR * colorFlow(prev, c)
  );
}

/**
 * Next middle slide after `prev` (prd 3.16.6): candidates with `similarity < 0.80` to `prev`
 * when any exist, else all; the max {@link orderScore}; exact ties → earliest `order`.
 */
function pickNext<T extends CarouselCandidate>(prev: T, remaining: ReadonlyArray<T>): T {
  const distinct = remaining.filter((c) => similarity(prev, c) < ORDER_MAX_ADJACENT_SIMILARITY);
  const pool = distinct.length > 0 ? distinct : remaining;
  let best = pool[0] as T;
  let bestScore = orderScore(prev, best);
  for (const c of pool.slice(1)) {
    const score = orderScore(prev, c);
    if (score > bestScore || (score === bestScore && c.order < best.order)) {
      best = c;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Orders slides with a fixed `cover` in slot 1 (prd 3.16.6): with `rest` of length `m` (N = m + 1)
 * — N = 1 → `[cover]`; N = 2 → `[cover, rest[0]]`; N ≥ 3 → slot N = the strongest of `rest` by
 * cover score (tie → earliest), then slots 2…N−1 greedily left to right by {@link pickNext}, the
 * previous slide of slot 2 being the cover. The last slot takes no part in the contrast / colour /
 * similarity scoring. The caller passes the picked cover so later swaps (people minimum) never
 * move it.
 *
 * @param cover slot-1 slide (the max-strength slide of the carousel)
 * @param rest the other slides, any order; must not contain `cover`
 * @returns `[cover, ...middle, last]`
 */
export function orderFromCover<T extends CarouselCandidate>(cover: T, rest: ReadonlyArray<T>): T[] {
  if (rest.length <= 1) return [cover, ...rest];
  const last = [...rest].sort(compareCover)[0] as T;
  let remaining = rest.filter((c) => c !== last);
  const result: T[] = [cover];
  let prev: T = cover;
  while (remaining.length > 0) {
    const next = pickNext(prev, remaining);
    result.push(next);
    remaining = remaining.filter((c) => c !== next);
    prev = next;
  }
  result.push(last);
  return result;
}

/**
 * Strong start and end (prd 3.16.6) of a slide set: slot 1 = the max-strength slide by the
 * kind-weighted cover score (tie → earliest, see `compareCover`), the rest by
 * {@link orderFromCover}. Empty in → empty out.
 */
export function orderSlides<T extends CarouselCandidate>(slides: ReadonlyArray<T>): T[] {
  const cover = pickCover(slides);
  if (cover === undefined) return [];
  return orderFromCover(
    cover,
    slides.filter((c) => c !== cover),
  );
}
