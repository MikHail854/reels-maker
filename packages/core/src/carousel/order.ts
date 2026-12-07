/**
 * Slide order "strong start, strong second slide" (prd 3.16.6, replaces prd 3.7.4 and prd 3.7b.7):
 * the cover first; slot 2 — a second cover — the strongest remaining slide of the other
 * people/scene group, not similar to the cover; slots 3…N filled greedily for strength, a
 * people/scene contrast and a smooth colour flow, avoiding a run of three slides of one kind and
 * two near-identical slides side by side while another slide is available. No slot is reserved for
 * the end, so the weaker slides go last. User reordering (`slideOrder` overrides) is applied later
 * by `applyOverrides` and still wins.
 */
import { type CarouselCandidate, coverScore, pickCover, similarity } from './select';

/** Weight of the slide strength (cover score) in the greedy slot score. */
export const ORDER_WEIGHT_STRENGTH = 0.5; // prd 3.16.6
/** Weight of the people/scene contrast with the previous slide. */
export const ORDER_WEIGHT_CONTRAST = 0.3; // prd 3.16.6
/** Weight of the colour flow from the previous slide. */
export const ORDER_WEIGHT_COLOR = 0.2; // prd 3.16.6
/**
 * A candidate with `similarity` (embedding cosine, dHash fallback) at or above this to the cover
 * (slot 2) or to the previous slide (slots 3…N) is skipped while another one remains.
 */
export const ORDER_MAX_ADJACENT_SIMILARITY = 0.8; // prd 3.16.6
/** `colorFlow` when either histogram is missing or their lengths differ (neutral). */
export const ORDER_NEUTRAL_COLOR_FLOW = 0.5; // prd 3.16.6 (main-session decision)
/**
 * Run limit: a candidate of the same non-null `kind` as each of the previous this-many slides is
 * skipped while another one remains (so at most this many slides of one kind in a row).
 */
export const ORDER_MAX_KIND_RUN = 2; // prd 3.16.6

/** Slide group for slot 2 and the contrast term: `people` vs scene (any other kind or `null`). */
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
 * Greedy slot score for slots 3…N (prd 3.16.6): `0.5·strength + 0.3·contrast + 0.2·colorFlow`,
 * where `strength` = cover score, `contrast` = 1 when the people/scene group differs from `prev`.
 */
export function orderScore(prev: CarouselCandidate, c: CarouselCandidate): number {
  const contrast = isPeople(prev) !== isPeople(c) ? 1 : 0;
  return (
    ORDER_WEIGHT_STRENGTH * coverScore(c) +
    ORDER_WEIGHT_CONTRAST * contrast +
    ORDER_WEIGHT_COLOR * colorFlow(prev, c)
  );
}

/** Strongest of a non-empty list by `compareCover` (cover score desc, tie → earliest). */
function strongest<T extends CarouselCandidate>(list: ReadonlyArray<T>): T {
  return pickCover(list) as T;
}

/**
 * Slot 2 (prd 3.16.6): pool = `rest` with `similarity < 0.80` to the cover (all of `rest` when
 * none); within the pool the strongest slide of the other people/scene group, else the strongest.
 */
function pickSecond<T extends CarouselCandidate>(cover: T, rest: ReadonlyArray<T>): T {
  const distinct = rest.filter((c) => similarity(cover, c) < ORDER_MAX_ADJACENT_SIMILARITY);
  const pool = distinct.length > 0 ? distinct : rest;
  const otherGroup = pool.filter((c) => isPeople(c) !== isPeople(cover));
  return strongest(otherGroup.length > 0 ? otherGroup : pool);
}

/**
 * Run limit (prd 3.16.6, 3.15.3): `true` when `c` has the same non-null `kind` as each of the last
 * {@link ORDER_MAX_KIND_RUN} placed slides (`null` never matches).
 */
function extendsRun(placed: ReadonlyArray<CarouselCandidate>, c: CarouselCandidate): boolean {
  if (c.kind === null || placed.length < ORDER_MAX_KIND_RUN) return false;
  return placed.slice(-ORDER_MAX_KIND_RUN).every((p) => p.kind === c.kind);
}

/**
 * Run-limit lookahead (prd 3.16.6, constraint (a)): `true` when, after placing `c`, every non-null
 * kind K among the other `remaining` slides can still avoid a run of three:
 * `ceil(count_K / ORDER_MAX_KIND_RUN) ≤ others_K + 1`, where `others_K` = remaining slides not of
 * kind K (`null` kinds included). An approximation of real feasibility: it ignores a K run already
 * ending at the boundary (the last placed slides, including `c`).
 */
function keepsRunsAvoidable(
  remaining: ReadonlyArray<CarouselCandidate>,
  c: CarouselCandidate,
): boolean {
  const left = remaining.filter((r) => r !== c);
  const counts = new Map<string, number>();
  for (const r of left) if (r.kind !== null) counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1);
  for (const count of counts.values()) {
    if (Math.ceil(count / ORDER_MAX_KIND_RUN) > left.length - count + 1) return false;
  }
  return true;
}

/**
 * Candidates for the next greedy slot (prd 3.16.6): those passing both soft constraints — (a) run
 * limit (does not extend a run of {@link ORDER_MAX_KIND_RUN} and keeps runs avoidable for the
 * remaining slides, see `keepsRunsAvoidable`), (b) `similarity < 0.80` to the previous slide; else
 * those passing (a); else those passing (b); else all.
 */
function nextPool<T extends CarouselCandidate>(
  placed: ReadonlyArray<T>,
  remaining: ReadonlyArray<T>,
): ReadonlyArray<T> {
  const prev = placed[placed.length - 1] as T;
  const passA = remaining.filter((c) => !extendsRun(placed, c) && keepsRunsAvoidable(remaining, c));
  const passB = (list: ReadonlyArray<T>) =>
    list.filter((c) => similarity(prev, c) < ORDER_MAX_ADJACENT_SIMILARITY);
  const both = passB(passA);
  if (both.length > 0) return both;
  if (passA.length > 0) return passA;
  const onlyB = passB(remaining);
  return onlyB.length > 0 ? onlyB : remaining;
}

/**
 * Next slide for slots 3…N (prd 3.16.6): the max {@link orderScore} after the last placed slide
 * over {@link nextPool}; exact ties → earliest `order`.
 */
function pickNext<T extends CarouselCandidate>(
  placed: ReadonlyArray<T>,
  remaining: ReadonlyArray<T>,
): T {
  const prev = placed[placed.length - 1] as T;
  const pool = nextPool(placed, remaining);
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
 * Orders slides with a fixed `cover` in slot 1 (prd 3.16.6). Slot 2 (when `rest` is non-empty) =
 * the strongest slide (cover score, tie → earliest) of the other people/scene group among those
 * with `similarity < 0.80` to the cover (all when none; the strongest of that pool when no slide
 * of the other group is in it). Slots 3…N greedily left to right: max
 * `0.5·strength + 0.3·contrast + 0.2·colorFlow` vs the previous slide over the candidates that
 * pass the run limit (no third slide of one non-null kind in a row, nor a slide that would leave
 * the remaining slides unable to avoid such a run) and the 0.80 similarity skip
 * vs the previous slide — falling back to the run limit only, then the similarity skip only, then
 * all; ties → earliest. Nothing is reserved for the end. The caller passes the picked cover so
 * later swaps (people minimum) never move it. Inputs are not mutated.
 *
 * @param cover slot-1 slide (the max-strength slide of the carousel)
 * @param rest the other slides, any order; must not contain `cover`
 * @returns `[cover, second, ...]`, `N = rest.length + 1` slides
 */
export function orderFromCover<T extends CarouselCandidate>(cover: T, rest: ReadonlyArray<T>): T[] {
  const result: T[] = [cover];
  if (rest.length === 0) return result;
  const second = pickSecond(cover, rest);
  result.push(second);
  let remaining = rest.filter((c) => c !== second);
  while (remaining.length > 0) {
    const next = pickNext(result, remaining);
    result.push(next);
    remaining = remaining.filter((c) => c !== next);
  }
  return result;
}

/**
 * Strong start, strong second slide (prd 3.16.6) of a slide set: slot 1 = the max-strength slide
 * by the kind-weighted cover score (tie → earliest, see `compareCover`), the rest by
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
