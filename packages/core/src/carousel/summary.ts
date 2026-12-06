/**
 * Trip summary carousel "Итоги поездки" (prd 3.7b): best of the whole trip with every chapter
 * represented when possible, its title and alternates.
 */
import { SUMMARY_ALTERNATES_MAX } from '../constants';
import { formatRuDateRange } from '../chapters/naming';
import type { Place } from '../types/plan';
import { type CarouselCandidate, compareCover, mmrSelect, pickCover, storyOrder } from './select';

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

/**
 * Coverage pass (prd 3.7b.5): chapters sorted by their best candidate's cover score desc (tie →
 * earlier best); each not yet represented chapter contributes its best candidate while there
 * are fewer than `n` slides. The cover's chapter is already represented.
 */
function coveragePass<T extends SummaryCandidate>(
  cover: T,
  candidates: ReadonlyArray<T>,
  n: number,
): T[] {
  const bestByChapter = new Map<number, T>();
  for (const c of candidates) {
    const best = bestByChapter.get(c.chapterIndex);
    if (best === undefined || compareCover(c, best) < 0) bestByChapter.set(c.chapterIndex, c);
  }
  const picked = [cover];
  const ranked = [...bestByChapter.values()].sort(compareCover);
  for (const best of ranked) {
    if (picked.length >= n) break;
    if (best.chapterIndex !== cover.chapterIndex) picked.push(best);
  }
  return picked;
}

/**
 * Summary slides (prd 3.7b.2–3.7b.7): `N = min(carouselSize, candidates)`; cover = global best
 * cover score (tie → earliest); coverage pass (one best photo per chapter, strongest chapters
 * first, the weakest skipped when chapters outnumber `N − 1`); MMR fill (λ 0.6) with a per-chapter
 * cap `ceil(N / chapterCount) + 1`, where `chapterCount` = chapters that have candidates. When the
 * cap leaves too few takeable candidates the summary has fewer than `N` slides. Order: cover
 * first, then chronological.
 *
 * The ≥ 2 chapter-carousels condition (prd 3.7b.1) is checked by the caller.
 *
 * @param candidates kept photos of the whole trip minus uncleared suspects (prd 3.7b.3)
 * @returns slides in order; empty without candidates
 */
export function selectSummaryCarousel<T extends SummaryCandidate>(
  candidates: ReadonlyArray<T>,
  carouselSize: number,
): T[] {
  const cover = pickCover(candidates);
  if (cover === undefined) return [];
  const n = Math.min(carouselSize, candidates.length);
  const covered = coveragePass(cover, candidates, n);
  const chapterCount = new Set(candidates.map((c) => c.chapterIndex)).size;
  const cap = Math.ceil(n / chapterCount) + 1; // prd 3.7b.6
  const inSummary = new Set<T>(covered);
  const pool = candidates.filter((c) => !inSummary.has(c));
  const filled = mmrSelect(
    covered,
    pool,
    n - covered.length,
    (c, picked) => picked.filter((p) => p.chapterIndex === c.chapterIndex).length < cap,
  );
  return storyOrder(cover, [...covered.slice(1), ...filled]);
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
  const from = chapters.reduce((m, c) => Math.min(m, c.fromWallMs), Number.POSITIVE_INFINITY);
  const to = chapters.reduce((m, c) => Math.max(m, c.toWallMs), Number.NEGATIVE_INFINITY);
  return `${SUMMARY_TITLE_PREFIX} · ${formatRuDateRange(from, to)}`;
}
