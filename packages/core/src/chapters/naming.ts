/**
 * Chapter place, title and day index (prd 3.6.4), episode title parts (prd 3.18.1.4) and the
 * chapter drafts handed to carousel building (prd 3.6.5). Titles are Russian; dates are formatted from a fixed genitive month table
 * (no `Intl`, so the output is identical on every engine).
 */
import { localDayNumber } from '../time/localWall';
import type { Chapter, Place } from '../types/plan';
import { type GeoDataset, reverseGeocode } from './geo';
import {
  type ChapterEntry,
  chapterHasCarousel,
  type ChapterItem,
  type ChapterSegment,
  segmentFirst,
  segmentLast,
  segmentPhotoCount,
} from './segment';

/** Russian month names in the genitive case ("12 мая"), January first. */
export const RU_MONTHS_GENITIVE = [
  'января',
  'февраля',
  'марта',
  'апреля',
  'мая',
  'июня',
  'июля',
  'августа',
  'сентября',
  'октября',
  'ноября',
  'декабря',
] as const;

/** Prefix of generated chapter ids: `chapter:<id of the chapter's first item>`. */
export const CHAPTER_ID_PREFIX = 'chapter:';

/**
 * A chapter as produced by prd 3.6 (everything but the carousel): carousel selection (prd 3.7)
 * fills `carousel`/`alternates` when `hasCarousel` is true.
 */
export type ChapterDraft = Omit<Chapter, 'carousel' | 'alternates'> & {
  /** Number of kept photos (`itemIds.length`). */
  readonly photoCount: number;
  /** prd 3.6.5: false when the chapter has < 3 kept photos (`carousel = null`). */
  readonly hasCarousel: boolean;
  /**
   * Earliest local wall time over all entries (see `toLocalWallMs`); with mixed time zones wall
   * time is not monotone in capture order, so this is a min, not the first item's (prd 3.6.4,
   * input of the summary title, prd 3.7b.8).
   */
  readonly fromWallMs: number;
  /** Latest local wall time over all entries (max, see `fromWallMs`). */
  readonly toWallMs: number;
  /**
   * Reverse-geocoded place of every geotagged item whose lookup resolved (city or country-only),
   * in capture order; items without GPS or without a lookup result are skipped. Input of the
   * summary title's most frequent places (prd 3.7b.8). Empty without a geo dataset.
   */
  readonly itemPlaces: ReadonlyArray<Place>;
};

/** Options of {@link nameChapters}. */
export type NamingOptions = {
  /** Decoded reverse-geocoding dataset (prd 3.10); `null` → every chapter is "no GPS". */
  readonly geo: GeoDataset | null;
};

function dayParts(wallMs: number): { day: number; month: number; year: number } {
  const date = new Date(wallMs);
  return { day: date.getUTCDate(), month: date.getUTCMonth(), year: date.getUTCFullYear() };
}

function monthName(month: number): string {
  return RU_MONTHS_GENITIVE[month] ?? '';
}

/**
 * Russian date (range) of a chapter from local wall times (prd 3.6.4):
 * one day `"12 мая"`; same month `"12–14 мая"` (en dash, no spaces); different months (or years)
 * `"30 апреля – 2 мая"` (spaced en dash; the year is never shown).
 *
 * @param fromWallMs local wall time of the first item, see `toLocalWallMs`
 * @param toWallMs local wall time of the last item
 */
export function formatRuDateRange(fromWallMs: number, toWallMs: number): string {
  const from = dayParts(Math.min(fromWallMs, toWallMs));
  const to = dayParts(Math.max(fromWallMs, toWallMs));
  const sameMonth = from.month === to.month && from.year === to.year;
  if (sameMonth && from.day === to.day) return `${to.day} ${monthName(to.month)}`;
  if (sameMonth) return `${from.day}–${to.day} ${monthName(to.month)}`;
  return `${from.day} ${monthName(from.month)} – ${to.day} ${monthName(to.month)}`;
}

type PlaceTally = { place: Place; count: number; firstIndex: number };

function placeKey(place: Place): string {
  return JSON.stringify([place.name, place.country]);
}

/** Most frequent place of a tally; tie → the one seen first (the earliest item). */
function mostFrequent(tally: ReadonlyMap<string, PlaceTally>): Place | null {
  let best: PlaceTally | null = null;
  for (const t of tally.values()) {
    if (
      best === null ||
      t.count > best.count ||
      (t.count === best.count && t.firstIndex < best.firstIndex)
    ) {
      best = t;
    }
  }
  return best === null ? null : best.place;
}

/**
 * Reverse-geocodes every geotagged entry (prd 3.10) in capture order; entries without GPS or
 * without a lookup result are skipped. No dataset → `[]`.
 */
function lookupPlaces(entries: ReadonlyArray<ChapterEntry>, geo: GeoDataset | null): Place[] {
  if (geo === null) return [];
  const places: Place[] = [];
  for (const { item } of entries) {
    if (item.gps === null) continue;
    const place = reverseGeocode(geo, item.gps.lat, item.gps.lon);
    if (place !== null) places.push(place);
  }
  return places;
}

/** Majority place of capture-ordered lookups (rules of {@link chapterPlace}). */
function majorityPlace(places: ReadonlyArray<Place>): Place | null {
  const cities = new Map<string, PlaceTally>();
  const countries = new Map<string, PlaceTally>();
  places.forEach((place, index) => {
    const tally = place.name === null ? countries : cities;
    const key = placeKey(place);
    const t = tally.get(key);
    if (t === undefined) tally.set(key, { place, count: 1, firstIndex: index });
    else t.count += 1;
  });
  return mostFrequent(cities) ?? mostFrequent(countries);
}

/**
 * Place of a chapter (prd 3.6.4, prd 3.10): every geotagged item is reverse-geocoded; the most
 * frequent **city** (`name` + `country`) wins, tie → the city of the earliest item. Country-only
 * lookups (`{ name: null, country }`) count only when no item of the chapter resolved to a city;
 * then the most frequent country wins (same tie rule). No geotagged item / no lookup result /
 * no dataset → `null`.
 *
 * @param entries chapter entries in capture order
 */
export function chapterPlace(
  entries: ReadonlyArray<ChapterEntry>,
  geo: GeoDataset | null,
): Place | null {
  return majorityPlace(lookupPlaces(entries, geo));
}

/**
 * Chapter title (prd 3.6.4): `"{city}, {dates}"` (a country-only place uses the country name
 * as the city); without a place `"День {n} · {dates}"`. `{dates}` is {@link formatRuDateRange}
 * of the chapter's earliest and latest local wall times (`"12 мая"`, `"12–14 мая"`,
 * `"30 апреля – 2 мая"`).
 *
 * @param fromWallMs earliest local wall time of the chapter's items
 * @param toWallMs latest local wall time of the chapter's items
 * @param dayIndex trip day index of the chapter's first (earliest) day, starting at 1
 */
export function chapterTitle(
  place: Place | null,
  fromWallMs: number,
  toWallMs: number,
  dayIndex: number,
): string {
  const dates = formatRuDateRange(fromWallMs, toWallMs);
  const label = placeLabel(place);
  return label === null ? `День ${dayIndex} · ${dates}` : `${label}, ${dates}`;
}

/** Label of a place: city, else country, else `null` (prd 3.6.4). */
function placeLabel(place: Place | null | undefined): string | null {
  return place?.name ?? place?.country ?? null;
}

/**
 * Place name of a chapter (prd 3.6.4): its city, else its country, else `null` (no place). The one
 * rule behind chapter titles, review group titles (prd 3.22.6.3), short titles (prd 3.22.6.7) and
 * the caption `{place}` slot (prd 3.22.8.3).
 */
export function placeName(chapter: Pick<Chapter, 'place'>): string | null {
  return placeLabel(chapter.place);
}

/**
 * Whether any of `chapters` has a place name (prd 3.22.6.3: a review group without one is titled
 * `День {n}`).
 */
export function hasPlaceName(chapters: ReadonlyArray<Pick<Chapter, 'place'>>): boolean {
  return chapters.some((c) => placeName(c) !== null);
}

/**
 * Trip day index of a local wall time (prd 3.6.4): calendar days since the trip's first local
 * day, starting at 1 (days without items still count: a chapter two days after the start is
 * "День 3").
 *
 * @param tripStartWallMs the earliest local wall time of the trip
 */
export function tripDayIndex(wallMs: number, tripStartWallMs: number): number {
  return localDayNumber(wallMs) - localDayNumber(tripStartWallMs) + 1;
}

/** Part of the day in an episode title (prd 3.18.1.4). */
export type DayPart = 'утро' | 'день' | 'вечер' | 'ночь';

/**
 * Part of the day of a local wall time (prd 3.18.1.4): `утро` 05:00–11:59, `день` 12:00–16:59,
 * `вечер` 17:00–22:59, `ночь` 23:00–04:59.
 *
 * @param wallMs local wall time, see `toLocalWallMs`
 */
export function dayPart(wallMs: number): DayPart {
  const hour = new Date(wallMs).getUTCHours();
  if (hour >= 5 && hour < 12) return 'утро';
  if (hour >= 12 && hour < 17) return 'день';
  if (hour >= 17 && hour < 23) return 'вечер';
  return 'ночь';
}

/**
 * Episode parts of the segments (prd 3.18.1.4, prd 3.22.6.7): `"{part}"` for an episode, part from
 * the local wall time of its first item; when several episodes of one split chapter share a part,
 * each gets `"{part}, часть {k}"`, k = 1, 2… in time order among them. Unsplit chapters → `null`.
 * Stored as `Chapter.part`.
 *
 * @param segments all segments of the trip in chronological order
 */
export function episodeParts(segments: ReadonlyArray<ChapterSegment>): Array<string | null> {
  const parts = segments.map((s) => (s.episode === null ? null : dayPart(segmentFirst(s).wallMs)));
  const key = (i: number): string => JSON.stringify([segments[i]?.episode?.group, parts[i]]);
  const totals = new Map<string, number>();
  parts.forEach((part, i) => {
    if (part !== null) totals.set(key(i), (totals.get(key(i)) ?? 0) + 1);
  });
  const seen = new Map<string, number>();
  return parts.map((part, i) => {
    if (part === null) return null;
    const k = (seen.get(key(i)) ?? 0) + 1;
    seen.set(key(i), k);
    return (totals.get(key(i)) ?? 0) > 1 ? `${part}, часть ${k}` : part;
  });
}

/**
 * Title suffixes of the segments (prd 3.18.1.4): `" · {part}"` with the part of
 * {@link episodeParts} (`" · день, часть 1"`); unsplit chapters → `""`.
 *
 * @param segments all segments of the trip in chronological order
 */
export function episodeTitleSuffixes(segments: ReadonlyArray<ChapterSegment>): string[] {
  return episodeParts(segments).map((part) => (part === null ? '' : ` · ${part}`));
}

function toDraft(
  segment: ChapterSegment,
  tripStartWallMs: number,
  geo: GeoDataset | null,
  part: string | null,
): ChapterDraft {
  const head = segmentFirst(segment);
  const tail = segmentLast(segment);
  const walls = segment.entries.map((e) => e.wallMs);
  const fromWallMs = Math.min(...walls);
  const toWallMs = Math.max(...walls);
  const itemPlaces = lookupPlaces(segment.entries, geo);
  const place = majorityPlace(itemPlaces);
  const ids = (kind: ChapterItem['kind']): string[] =>
    segment.entries.filter((e) => e.item.kind === kind).map((e) => e.item.id);
  const photoCount = segmentPhotoCount(segment);
  return {
    id: `${CHAPTER_ID_PREFIX}${head.item.id}`,
    title:
      chapterTitle(place, fromWallMs, toWallMs, tripDayIndex(fromWallMs, tripStartWallMs)) +
      (part === null ? '' : ` · ${part}`),
    ...(part === null ? {} : { part }), // prd 3.22.6.7
    place,
    dateFrom: head.item.capturedAt,
    dateTo: tail.item.capturedAt,
    itemIds: ids('photo'),
    videoIds: ids('video'),
    photoCount,
    hasCarousel: chapterHasCarousel(photoCount),
    fromWallMs,
    toWallMs,
    itemPlaces,
  };
}

/**
 * Turns segments of the whole trip (from `segmentChapters`) into chapter drafts (prd 3.6.4,
 * prd 3.6.5): place by majority, Russian title, trip day index, epoch-ms date range, photo /
 * video ids, `hasCarousel`, plus the wall-time range and per-item places that the trip summary
 * title needs (prd 3.7b.8). The id is `chapter:<first item id>` — deterministic, stable while
 * the chapter starts with the same item, unique for unique item ids, never `"summary"`.
 * Episodes of a split dense chapter (prd 3.18.1) are named like chapters from their own items,
 * plus the part-of-day suffix of {@link episodeTitleSuffixes}; their `part` (prd 3.22.6.7) is
 * {@link episodeParts}.
 * Pass all segments of the trip at once: day indexes count from the earliest local day among them.
 */
export function nameChapters(
  segments: ReadonlyArray<ChapterSegment>,
  options: NamingOptions,
): ChapterDraft[] {
  const walls = segments.flatMap((s) => s.entries.map((e) => e.wallMs));
  const tripStartWallMs = walls.reduce((min, w) => Math.min(min, w), Number.POSITIVE_INFINITY);
  const parts = episodeParts(segments);
  return segments.map((segment, i) =>
    toDraft(segment, tripStartWallMs, options.geo, parts[i] ?? null),
  );
}
