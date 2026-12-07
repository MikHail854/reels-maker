/**
 * Trip summary carousel "Итоги поездки" (prd 3.7b): best of the whole trip with every chapter
 * represented when possible, its title and alternates.
 */
import { SUMMARY_ALTERNATES_MAX } from '../constants';
import { formatRuDateRange } from '../chapters/naming';
import { spanWallRange } from '../plan/tripDateRange';
import type { Place } from '../types/plan';
import {
  type CanTake,
  fitsKindCaps,
  type KindCaps,
  SUMMARY_KIND_CAPS,
  SUMMARY_PEOPLE_MIN,
  SUMMARY_PEOPLE_MIN_DIVISOR,
  SUMMARY_PEOPLE_MIN_POOL,
} from '../quality/subject';
import {
  aboveFloor,
  CAROUSEL_MIN_SLIDES,
  type CarouselCandidate,
  compareCover,
  distinctFromSlides,
  ensurePeople,
  mmrSelectCapped,
  pickCover,
} from './select';
import { orderFromCover } from './order';

/** Prefix of the summary title. */
export const SUMMARY_TITLE_PREFIX = 'Итоги поездки'; // prd 3.7b.8
/** At most this many places appear in the summary title. */
export const SUMMARY_TITLE_MAX_PLACES = 3; // prd 3.7b.8
/** A trip needs at least this many chapters with a carousel to get a summary. */
export const SUMMARY_MIN_CHAPTER_CAROUSELS = 2; // prd 3.7b.1

/** A summary candidate: a carousel candidate tagged with its chapter. */
export type SummaryCandidate = CarouselCandidate & {
  /** Index of the candidate's chapter in the plan (chronological). */
  readonly chapterIndex: number;
};

/** Candidates grouped by chapter, each group sorted by cover score (best first). */
function byChapter<T extends SummaryCandidate>(candidates: ReadonlyArray<T>): T[][] {
  const groups = new Map<number, T[]>();
  for (const c of candidates) {
    const group = groups.get(c.chapterIndex);
    if (group === undefined) groups.set(c.chapterIndex, [c]);
    else group.push(c);
  }
  return [...groups.values()].map((g) => g.sort(compareCover));
}

/**
 * Coverage pass (prd 3.7b.5, prd 3.15.3): chapters sorted by their best candidate's cover score
 * desc (tie → earlier best); each not yet represented chapter contributes its best candidate that
 * fits the kind `caps` (the slides so far, cover included, count toward them) and is not
 * near-identical to a slide so far (prd 3.16.2) while there are fewer than `n` slides; a chapter
 * with no fitting candidate is skipped. The cover's chapter is
 * already represented.
 */
function coveragePass<T extends SummaryCandidate>(
  cover: T,
  candidates: ReadonlyArray<T>,
  n: number,
  caps: KindCaps,
): T[] {
  const picked = [cover];
  const ranked = byChapter(candidates).sort((a, b) => compareCover(a[0] as T, b[0] as T));
  for (const group of ranked) {
    if (picked.length >= n) break;
    if (group[0]?.chapterIndex === cover.chapterIndex) continue;
    const fit = group.find(
      (c) => fitsKindCaps(c.kind, picked, caps) && distinctFromSlides(c, picked), // prd 3.16.2
    );
    if (fit !== undefined) picked.push(fit);
  }
  return picked;
}

/** Summary people minimum (prd 3.15.3): `min(4, ceil(n / 3))` when the pool has ≥ 3 people. */
function summaryPeopleMin(candidates: ReadonlyArray<CarouselCandidate>, n: number): number {
  const people = candidates.filter((c) => c.kind === 'people').length;
  if (people < SUMMARY_PEOPLE_MIN_POOL) return 0;
  return Math.min(SUMMARY_PEOPLE_MIN, Math.ceil(n / SUMMARY_PEOPLE_MIN_DIVISOR));
}

/**
 * Summary eligible set (prd 3.16.5): candidates with `coverScore ≥ floor` (`F_summary`); when
 * fewer than {@link CAROUSEL_MIN_SLIDES} pass, the top 3 candidates by cover score (tie → earliest).
 */
export function summaryEligible<T extends SummaryCandidate>(
  candidates: ReadonlyArray<T>,
  floor: number | null,
): T[] {
  const eligible = aboveFloor(candidates, floor);
  if (eligible.length >= CAROUSEL_MIN_SLIDES) return eligible;
  return [...candidates].sort(compareCover).slice(0, CAROUSEL_MIN_SLIDES);
}

/**
 * Summary slides (prd 3.16.5, prd 3.7b.3–3.7b.6, prd 3.15.3, prd 3.16.6): eligible = {@link summaryEligible}
 * (`F_summary`, else the top 3); everything below works inside the eligible set only.
 * `N = min(carouselSize, eligible)` (`carouselSize` is a maximum); cover = best kind-weighted cover
 * score (tie → earliest); coverage pass (one best photo per chapter that has an eligible photo and
 * fits the kind caps — at most 1 food, 1 utility, 1 interior, 1 animal slide — strongest chapters
 * first, the weakest skipped when chapters outnumber `N − 1`); MMR fill (λ 0.6) with the same kind
 * caps and a per-chapter cap `ceil(N / chapterCount) + 1`, where `chapterCount` = chapters that
 * have eligible photos; when the kind caps leave the summary short, the rest is filled ignoring
 * them (per-chapter cap still honoured). When the per-chapter cap leaves too few takeable
 * candidates the summary has fewer than `N` slides. With ≥ 3 eligible `people` candidates, at
 * least `min(4, ceil(N / 3))` people slides are swapped in (see `ensurePeople`). No slide is
 * near-identical to another (prd 3.16.2) in any pass; the summary is shorter than `N` when too few
 * distinct candidates remain. When that leaves fewer than 3 slides, the eligible set is widened by
 * the next candidate in cover order (tie → earliest) and the selection re-run until it has 3 slides
 * or the candidates run out (prd 3.16.5: the summary always has N ≥ 3; main-session decision); a
 * summary with ≥ 3 slides is never widened. Order: strong start, strong second slide (prd 3.16.6,
 * see `orderFromCover`).
 *
 * The ≥ 2 chapter-carousels condition (prd 3.7b.1) is checked by the caller.
 *
 * @param candidates kept photos of the whole trip minus uncleared suspects (prd 3.7b.3)
 * @param floor `F_summary` (see `strengthFloor`); `null` = no floor
 * @returns slides in order; empty without candidates
 */
export function selectSummaryCarousel<T extends SummaryCandidate>(
  candidates: ReadonlyArray<T>,
  carouselSize: number,
  floor: number | null = null,
): T[] {
  const eligible = summaryEligible(candidates, floor); // prd 3.16.5
  let slides = selectFromEligible(eligible, carouselSize);
  if (slides.length >= CAROUSEL_MIN_SLIDES) return slides;
  // prd 3.16.5 (main-session decision): widen by the next candidate in cover order until 3 slides
  const ranked = [...candidates].sort(compareCover);
  for (let k = eligible.length + 1; k <= ranked.length; k++) {
    // A weaker candidate near-identical to a current slide cannot add a slide: skip the re-run
    // (bounds the cost when a large top set collapses to < 3 distinct photos).
    const added = ranked[k - 1];
    if (added === undefined || !distinctFromSlides(added, slides)) continue;
    slides = selectFromEligible(ranked.slice(0, k), carouselSize);
    if (slides.length >= CAROUSEL_MIN_SLIDES) break;
  }
  return slides;
}

/**
 * Summary selection (prd 3.7b.3–3.7b.6, prd 3.15.3, prd 3.16.6) inside `eligible`
 * (see {@link selectSummaryCarousel}).
 */
function selectFromEligible<T extends SummaryCandidate>(
  eligible: ReadonlyArray<T>,
  carouselSize: number,
): T[] {
  const cover = pickCover(eligible);
  if (cover === undefined) return [];
  const n = Math.min(carouselSize, eligible.length);
  const covered = coveragePass(cover, eligible, n, SUMMARY_KIND_CAPS);
  const chapterCount = new Set(eligible.map((c) => c.chapterIndex)).size;
  const cap = Math.ceil(n / chapterCount) + 1; // prd 3.7b.6
  const perChapter: CanTake<T> = (c, picked) =>
    picked.filter((p) => p.chapterIndex === c.chapterIndex).length < cap;
  const inSummary = new Set<T>(covered);
  const pool = eligible.filter((c) => !inSummary.has(c));
  const filled = mmrSelectCapped(covered, pool, n - covered.length, SUMMARY_KIND_CAPS, perChapter);
  const min = summaryPeopleMin(eligible, n); // prd 3.15.3
  const rest = ensurePeople(cover, [...covered.slice(1), ...filled], eligible, min, perChapter);
  return orderFromCover(cover, rest); // prd 3.16.6
}

/**
 * Summary alternates (prd 3.7b.9): the top {@link SUMMARY_ALTERNATES_MAX} of `kept` by cover score
 * (tie → earliest) that are not slides.
 *
 * @param kept kept photos eligible as alternates (uncleared suspects left out by the caller)
 */
export function summaryAlternates(
  kept: ReadonlyArray<CarouselCandidate>,
  slideIds: ReadonlySet<string>,
): string[] {
  return kept
    .filter((c) => !slideIds.has(c.id))
    .sort(compareCover)
    .slice(0, SUMMARY_ALTERNATES_MAX)
    .map((c) => c.id);
}

/** Per-chapter input of the summary title: places in capture order and the wall-time range. */
export type SummaryTitleChapter = {
  readonly itemPlaces: ReadonlyArray<Place>;
  /** Earliest local wall time of the chapter (see `toLocalWallMs`). */
  readonly fromWallMs: number;
  /** Latest local wall time of the chapter. */
  readonly toWallMs: number;
};

type PlaceCount = { label: string; count: number; first: number };

/** Counts places by display label in first-appearance order (city, else country). */
function tallyPlaces(places: ReadonlyArray<Place>): PlaceCount[] {
  const tally = new Map<string, PlaceCount>();
  places.forEach((place, index) => {
    const label = place.name ?? place.country;
    if (label === null) return;
    const key = JSON.stringify([place.name, place.country]);
    const t = tally.get(key);
    if (t === undefined) tally.set(key, { label, count: 1, first: index });
    else t.count += 1;
  });
  return [...tally.values()];
}

/**
 * Most frequent places of the trip for the summary title (prd 3.7b.8): counted like
 * `chapterPlace` — city lookups beat country-only ones, which count only when no item of the trip
 * resolved to a city; up to 3 by frequency (tie → earlier first appearance), returned in
 * chronological order of first appearance.
 *
 * @param places every resolved place of the trip in capture order (chapters' `itemPlaces`)
 */
export function summaryPlaces(places: ReadonlyArray<Place>): string[] {
  const cities = places.filter((p) => p.name !== null);
  const counted = tallyPlaces(cities.length > 0 ? cities : places);
  return counted
    .sort((a, b) => b.count - a.count || a.first - b.first)
    .slice(0, SUMMARY_TITLE_MAX_PLACES)
    .sort((a, b) => a.first - b.first)
    .map((p) => p.label);
}

/**
 * Summary title (prd 3.7b.8): `"Итоги поездки · {place1}, {place2}, {place3}"`; without places
 * `"Итоги поездки · {dates}"` with the trip's local-date range formatted like chapter titles
 * (`"12–14 мая"`, `"30 апреля – 2 мая"`).
 *
 * @param chapters chapters in chronological order (non-empty)
 */
export function summaryTitle(chapters: ReadonlyArray<SummaryTitleChapter>): string {
  const places = summaryPlaces(chapters.flatMap((c) => c.itemPlaces));
  if (places.length > 0) return `${SUMMARY_TITLE_PREFIX} · ${places.join(', ')}`;
  const range = spanWallRange(chapters);
  if (range === null) return SUMMARY_TITLE_PREFIX;
  return `${SUMMARY_TITLE_PREFIX} · ${formatRuDateRange(range.fromWallMs, range.toWallMs)}`;
}
