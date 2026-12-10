import { beforeEach, describe, expect, it } from 'vitest';

import {
  decodeGeoDataset,
  EARTH_RADIUS_KM,
  type GeoDataset,
  haversineKm,
} from '../src/chapters/geo';
import {
  CHAPTER_ID_PREFIX,
  chapterPlace,
  chapterTitle,
  formatRuDateRange,
  hasPlaceName,
  nameChapters,
  placeName,
  RU_MONTHS_GENITIVE,
  tripDayIndex,
} from '../src/chapters/naming';
import {
  type ChapterEntry,
  chapterHasCarousel,
  type ChapterItem,
  type ChapterSegment,
  isChapterBoundary,
  segmentChapters,
  segmentFirst,
  segmentLast,
} from '../src/chapters/segment';
import type { GeoPoint, PhotoItem, VideoItem } from '../src/types/media';
import { chapterSchema, SUMMARY_KEY } from '../src/types/plan';
import { makePhoto, makeVideo, resetFactories } from './factories';
import { encodeGeoDataset } from './geoFixture';

const M = 60_000;
const H = 60 * M;
/** Degrees of latitude per km along a meridian (same sphere as haversineKm). */
const DEG_PER_KM = 180 / (Math.PI * EARTH_RADIUS_KM);

const ISTANBUL: GeoPoint = { lat: 41.0082, lon: 28.9784 };
const IZMIR: GeoPoint = { lat: 38.4237, lon: 27.1428 };
const ATHENS: GeoPoint = { lat: 37.9838, lon: 23.7275 };
/** ≈ 99 km north of Istanbul: no city within 50 km, Istanbul within 300 km → country only. */
const THRACE_COUNTRYSIDE: GeoPoint = { lat: 41.9, lon: 28.9784 };
/** 99 km north of Athens: no city within 50 km, Athens is the nearest within 300 km → Greece only. */
const GREEK_COUNTRYSIDE: GeoPoint = { lat: ATHENS.lat + 99 * DEG_PER_KM, lon: ATHENS.lon };
/** Gulf of Guinea: no city within 300 km → no place. */
const OPEN_SEA: GeoPoint = { lat: 0, lon: 0 };

const GEO: GeoDataset = decodeGeoDataset(
  encodeGeoDataset({
    countries: ['Турция', 'Греция'],
    cities: [
      { name: 'Стамбул', ...ISTANBUL, country: 0 },
      { name: 'Измир', ...IZMIR, country: 0 },
      { name: 'Афины', ...ATHENS, country: 1 },
    ],
  }),
);

/** 2024-05-`day` `hh:mm` as UTC ms (= local wall time for offset 0). */
function may(day: number, hh: number, mm = 0): number {
  return Date.UTC(2024, 4, day, hh, mm);
}

/** A point `km` north of `from` along the meridian. */
function north(from: GeoPoint, km: number): GeoPoint {
  return { lat: from.lat + km * DEG_PER_KM, lon: from.lon };
}

function photo(capturedAt: number, overrides: Partial<PhotoItem> = {}): PhotoItem {
  return makePhoto({ capturedAt, tzOffsetMin: 0, gps: null, ...overrides });
}

function video(capturedAt: number, overrides: Partial<VideoItem> = {}): VideoItem {
  return makeVideo({ capturedAt, tzOffsetMin: 0, gps: null, ...overrides });
}

/** `count` photos one minute apart from `start`. */
function burst(start: number, count: number, overrides: Partial<PhotoItem> = {}): PhotoItem[] {
  return Array.from({ length: count }, (_, i) => photo(start + i * M, overrides));
}

function entry(item: ChapterItem, fallbackOffsetMin = 0): ChapterEntry {
  return { item, wallMs: item.capturedAt + (item.tzOffsetMin ?? fallbackOffsetMin) * M };
}

function segment(items: ReadonlyArray<ChapterItem>, fallbackOffsetMin = 0): ChapterSegment[] {
  return segmentChapters(items, { fallbackOffsetMin });
}

function chapterIds(segments: ReadonlyArray<ChapterSegment>): string[][] {
  return segments.map((s) => s.entries.map((e) => e.item.id));
}

function idsOf(items: ReadonlyArray<ChapterItem>): string[] {
  return items.map((i) => i.id);
}

beforeEach(() => {
  resetFactories();
});

describe('isChapterBoundary', () => {
  it('keeps one chapter when the gap is 3 h 59 min on the same day', () => {
    // prd 3.6.2: gap ≥ 4 h
    const a = entry(photo(may(1, 8)));
    const b = entry(photo(may(1, 11, 59)));

    expect(isChapterBoundary(a, b)).toBe(false);
  });

  it('splits when the gap is exactly 4 h', () => {
    // prd 3.6.2: gap ≥ 4 h
    const a = entry(photo(may(1, 8)));
    const b = entry(photo(may(1, 12)));

    expect(isChapterBoundary(a, b)).toBe(true);
  });

  it('keeps one chapter when the local day changes with a 59 min gap', () => {
    // prd 3.6.2: day change and gap ≥ 1 h
    const a = entry(photo(may(1, 23, 30)));
    const b = entry(photo(may(2, 0, 29)));

    expect(isChapterBoundary(a, b)).toBe(false);
  });

  it('splits when the local day changes with a 60 min gap', () => {
    // prd 3.6.2: day change and gap ≥ 1 h
    const a = entry(photo(may(1, 23, 30)));
    const b = entry(photo(may(2, 0, 30)));

    expect(isChapterBoundary(a, b)).toBe(true);
  });

  it('keeps one chapter when a 60 min gap stays within the same local day', () => {
    // prd 3.6.2: the 1 h rule needs a day change
    const a = entry(photo(may(1, 10)));
    const b = entry(photo(may(1, 13)));

    expect(isChapterBoundary(a, b)).toBe(false);
  });

  it('keeps one chapter when two geotagged items are 29 km apart', () => {
    // prd 3.6.2: distance ≥ 30 km
    const a = entry(photo(may(1, 10), { gps: ISTANBUL }));
    const b = entry(photo(may(1, 10, 1), { gps: north(ISTANBUL, 29) }));

    expect(isChapterBoundary(a, b)).toBe(false);
  });

  it('splits when two geotagged items are 30 km apart', () => {
    // prd 3.6.2: distance ≥ 30 km (haversine)
    const far = north(ISTANBUL, 30.000_001);
    const a = entry(photo(may(1, 10), { gps: ISTANBUL }));
    const b = entry(photo(may(1, 10, 1), { gps: far }));

    expect(haversineKm(ISTANBUL.lat, ISTANBUL.lon, far.lat, far.lon)).toBeGreaterThanOrEqual(30);
    expect(isChapterBoundary(a, b)).toBe(true);
  });

  it('ignores distance when one of the items has no GPS', () => {
    // prd 3.6.2: "both geotagged"
    const a = entry(photo(may(1, 10), { gps: ISTANBUL }));
    const b = entry(photo(may(1, 10, 1), { gps: null }));

    expect(isChapterBoundary(a, b)).toBe(false);
  });

  it('detects the day change in the item time zone when tzOffsetMin is set', () => {
    // prd 3.6.1: local wall time — 22:30 and 23:40 UTC are 23:30 and 00:40 at UTC+1
    const a = entry(photo(may(1, 22, 30), { tzOffsetMin: 60 }));
    const b = entry(photo(may(1, 23, 40), { tzOffsetMin: 60 }));

    expect(isChapterBoundary(a, b)).toBe(true);
  });

  it('sees no day change for the same instants at UTC+3', () => {
    // prd 3.6.1: 01:30 and 02:40 local on the same day
    const a = entry(photo(may(1, 22, 30), { tzOffsetMin: 180 }));
    const b = entry(photo(may(1, 23, 40), { tzOffsetMin: 180 }));

    expect(isChapterBoundary(a, b)).toBe(false);
  });

  it('measures the gap in real elapsed time when the time zone changes', () => {
    // prd 3.6.2: a 90 min flight from UTC+3 to UTC−5 is not a 4 h gap
    const a = entry(photo(may(1, 10), { tzOffsetMin: 180 }));
    const b = entry(photo(may(1, 11, 30), { tzOffsetMin: -300 }));

    expect(isChapterBoundary(a, b)).toBe(false);
  });
});

describe('segmentChapters', () => {
  it('returns no chapters when there are no items', () => {
    // prd 3.6.1: input is the kept items; none → no chapters
    expect(segmentChapters([], { fallbackOffsetMin: 0 })).toEqual([]);
  });

  it('returns one chapter when the input is a single item', () => {
    // prd 3.6.3: a lone small chapter has no neighbour and stays
    const only = photo(may(1, 10));

    expect(chapterIds(segment([only]))).toEqual([[only.id]]);
  });

  it('splits two bursts of 6 photos 4 h apart into two chapters', () => {
    // prd 3.6.2
    const morning = burst(may(1, 8), 6);
    const afternoon = burst(may(1, 8, 5) + 4 * H, 6);

    const chapters = segment([...morning, ...afternoon]);

    expect(chapterIds(chapters)).toEqual([idsOf(morning), idsOf(afternoon)]);
  });

  it('keeps two bursts 3 h 59 min apart in one chapter', () => {
    // prd 3.6.2
    const morning = burst(may(1, 8), 6);
    const later = burst(may(1, 8, 5) + 4 * H - M, 6);

    const chapters = segment([...morning, ...later]);

    expect(chapterIds(chapters)).toEqual([idsOf([...morning, ...later])]);
  });

  it('sorts items by capture time regardless of input order', () => {
    // prd 3.6.1
    const items = burst(may(1, 8), 6);

    const chapters = segment([...items].reverse());

    expect(chapterIds(chapters)).toEqual([idsOf(items)]);
  });

  it('is deterministic when the input order is shuffled', () => {
    // prd 3.6.1: sorted by capturedAt; core functions are pure
    const items = [
      ...burst(may(1, 8), 2),
      ...burst(may(1, 14), 7),
      ...burst(may(2, 9), 3),
      ...burst(may(3, 9), 6),
    ];
    const shuffled = [...items.slice(5), ...items.slice(0, 5).reverse()];

    expect(segment(shuffled)).toEqual(segment(items));
  });

  it('orders items by path when capture times are equal and the input is shuffled', () => {
    // prd 3.6.1: capture order with a deterministic tie-break (path, then id)
    const items = Array.from({ length: 6 }, () => photo(may(1, 10)));
    const shuffled = [items[3], items[0], items[5], items[1], items[4], items[2]].filter(
      (i): i is PhotoItem => i !== undefined,
    );

    const chapters = segment(shuffled);

    expect(chapterIds(chapters)).toEqual([idsOf(items)]);
    expect(segment([...items].reverse())).toEqual(chapters);
  });

  it('evaluates a fallback offset resolver for items without tzOffsetMin', () => {
    // prd 3.6.1: 22:30 → 23:40 UTC is one day at UTC, a day change at UTC+1 (65 min gap)
    const before = burst(may(1, 22, 30), 6, { tzOffsetMin: null });
    const after = burst(may(1, 23, 40), 6, { tzOffsetMin: null });

    const atUtc = segmentChapters([...before, ...after], { fallbackOffsetMin: () => 0 });
    const atUtcPlus1 = segmentChapters([...before, ...after], { fallbackOffsetMin: () => 60 });

    expect(atUtc).toHaveLength(1);
    expect(chapterIds(atUtcPlus1)).toEqual([idsOf(before), idsOf(after)]);
  });

  it('splits at a 30 km jump between geotagged bursts', () => {
    // prd 3.6.2
    const city = burst(may(1, 10), 6, { gps: ISTANBUL });
    const away = burst(may(1, 10, 10), 6, { gps: north(ISTANBUL, 31) });

    const chapters = segment([...city, ...away]);

    expect(chapterIds(chapters)).toEqual([idsOf(city), idsOf(away)]);
  });

  it('merges a small chapter into the time-closer previous neighbour on the same day', () => {
    // prd 3.6.3: B (2 photos) is 4 h 55 min after A and 4 h 59 min before C
    const a = burst(may(1, 8), 6);
    const b = burst(may(1, 13), 2);
    const c = burst(may(1, 18), 6);

    const chapters = segment([...a, ...b, ...c]);

    expect(chapterIds(chapters)).toEqual([idsOf([...a, ...b]), idsOf(c)]);
  });

  it('merges a small chapter into the time-closer next neighbour on the same day', () => {
    // prd 3.6.3: B is 5 h 55 min after A and 4 h 59 min before C
    const a = burst(may(1, 7), 6);
    const b = burst(may(1, 13), 2);
    const c = burst(may(1, 18), 6);

    const chapters = segment([...a, ...b, ...c]);

    expect(chapterIds(chapters)).toEqual([idsOf(a), idsOf([...b, ...c])]);
  });

  it('merges into the previous neighbour when both are equally close', () => {
    // prd 3.6.3 tie rule (documented): previous neighbour
    const a = burst(may(1, 8), 6); // ends 08:05
    const b = burst(may(1, 13, 5), 2); // 13:05–13:06: 5 h after A
    const c = burst(may(1, 18, 6), 6); // 5 h after B

    const chapters = segment([...a, ...b, ...c]);

    expect(chapterIds(chapters)).toEqual([idsOf([...a, ...b]), idsOf(c)]);
  });

  it('merges only into a neighbour on the same local day even if another is closer', () => {
    // prd 3.6.3: A (day 1) is 2.5 h before B, C (day 2) is 4.5 h after B
    const a = burst(may(1, 22, 55), 6); // ends 23:00
    const b = burst(may(2, 1, 30), 2); // ends 01:31
    const c = burst(may(2, 6, 1), 6);

    const chapters = segment([...a, ...b, ...c]);

    expect(chapterIds(chapters)).toEqual([idsOf(a), idsOf([...b, ...c])]);
  });

  it('keeps a small chapter when no neighbour is on the same local day', () => {
    // prd 3.6.3 "if none, it stays"
    const a = burst(may(1, 10), 6);
    const b = burst(may(2, 10), 2);
    const c = burst(may(3, 10), 6);

    const chapters = segment([...a, ...b, ...c]);

    expect(chapterIds(chapters)).toEqual([idsOf(a), idsOf(b), idsOf(c)]);
  });

  it('keeps a lone small chapter that is the whole trip', () => {
    // prd 3.6.3
    const only = burst(may(1, 10), 2);

    expect(chapterIds(segment(only))).toEqual([idsOf(only)]);
  });

  it('does not merge a chapter with 6 kept photos', () => {
    // prd 3.6.3: < 6 merges, 6 stays
    const a = burst(may(1, 8), 6);
    const b = burst(may(1, 13), 6);

    expect(chapterIds(segment([...a, ...b]))).toEqual([idsOf(a), idsOf(b)]);
  });

  it('merges a chapter of 5 photos and 3 videos because videos are not photos', () => {
    // prd 3.6.3 counts kept photos only
    const a = burst(may(1, 8), 6);
    const b = [
      ...burst(may(1, 13), 5),
      video(may(1, 13, 10)),
      video(may(1, 13, 11)),
      video(may(1, 13, 12)),
    ];

    const chapters = segment([...a, ...b]);

    expect(chapterIds(chapters)).toEqual([idsOf([...a, ...b])]);
  });

  it('merges small chapters repeatedly until the result has enough photos', () => {
    // prd 3.6.3: A+B is still small (4 photos) and merges again into C
    const a = burst(may(1, 6), 2);
    const b = burst(may(1, 11), 2);
    const c = burst(may(1, 16), 2);

    const chapters = segment([...a, ...b, ...c]);

    expect(chapterIds(chapters)).toEqual([idsOf([...a, ...b, ...c])]);
  });

  it('merges the chronologically first small chapter first when the order changes the result', () => {
    // prd 3.6.3: B (1 photo, 04:35) is 4 h 30 min after A and 4 h 10 min before C → B+C has 6
    // photos and stops. Merging C (5 photos, 08:45–08:49) first would pick D (4 h 05 min < 4 h 10
    // min), and B would then join C+D → A | BCD.
    const a = burst(may(1, 0), 6); // 00:00–00:05
    const b = burst(may(1, 4, 35), 1);
    const c = burst(may(1, 8, 45), 5);
    const d = burst(may(1, 12, 54), 6);

    const chapters = segment([...a, ...b, ...c, ...d]);

    expect(chapterIds(chapters)).toEqual([idsOf(a), idsOf([...b, ...c]), idsOf(d)]);
  });

  it('merges a midnight-spanning small chapter into the next neighbour when it is closer', () => {
    // prd 3.6.3: B = 23:50 May 1 + 00:20 May 2. A's last (May 1) meets B's first (May 1); B's last
    // (May 2) meets C's first (May 2) → both eligible; C (4 h 10 min) is closer than A (4 h 50 min).
    // Comparing chapter start days would leave only A eligible.
    const a = burst(may(1, 18, 55), 6); // ends 19:00
    const b = [photo(may(1, 23, 50)), photo(may(2, 0, 20))];
    const c = burst(may(2, 4, 30), 6);

    const chapters = segment([...a, ...b, ...c]);

    expect(chapterIds(chapters)).toEqual([idsOf(a), idsOf([...b, ...c])]);
  });

  it('merges a midnight-spanning small chapter into the previous neighbour when it is closer', () => {
    // prd 3.6.3: same layout, A (4 h 40 min) is closer than C (4 h 50 min). Comparing chapter end
    // days would leave only C eligible.
    const a = burst(may(1, 19, 5), 6); // ends 19:10
    const b = [photo(may(1, 23, 50)), photo(may(2, 0, 20))];
    const c = burst(may(2, 5, 10), 6);

    const chapters = segment([...a, ...b, ...c]);

    expect(chapterIds(chapters)).toEqual([idsOf([...a, ...b]), idsOf(c)]);
  });

  it('measures closeness in real elapsed time when the time zone changes', () => {
    // prd 3.6.3: B is 1 h 05 min after A by wall time (UTC+3 → UTC) but 4 h 05 min in real time;
    // C is 4 h 04 min after B → C is closer
    const a = burst(may(1, 6), 6, { tzOffsetMin: 180 }); // 06:00–06:05 UTC, wall 09:00–09:05
    const b = burst(may(1, 10, 10), 2); // wall 10:10–10:11
    const c = burst(may(1, 14, 15), 6);

    const chapters = segment([...a, ...b, ...c]);

    expect(chapterIds(chapters)).toEqual([idsOf(a), idsOf([...b, ...c])]);
  });

  it('keeps 3000 items one minute apart in one chapter when no gap reaches a boundary', () => {
    // prd 1: up to 3000 items; prd 3.6.2: day changes with 1 min gaps are no boundary
    const items = burst(may(1, 0), 3000); // 00:00 May 1 – 01:59 May 3

    const chapters = segment(items);

    expect(chapterIds(chapters)).toEqual([idsOf(items)]);
  });

  it('merges 3000 single-photo chapters into one when every consecutive pair is ≥ 30 km apart on one day', () => {
    // prd 1 + prd 3.6.2/3.6.3: alternating 40 km jumps one second apart on May 1 split every pair;
    // the first chapter grows to 6 photos, then each later single photo ties (1 s each way) and
    // goes to the previous chapter, so all chapters end in one
    const away = north(ISTANBUL, 40);
    const items = Array.from({ length: 3000 }, (_, i) =>
      photo(may(1, 10) + i * 1000, { gps: i % 2 === 0 ? ISTANBUL : away }),
    );

    const chapters = segment([...items].reverse());

    expect(chapterIds(chapters)).toEqual([idsOf(items)]);
  });

  it('merges across a 30 km jump on the same day', () => {
    // prd 3.6.3 overrides the distance boundary of 3.6.2
    const city = burst(may(1, 10), 6, { gps: ISTANBUL });
    const away = burst(may(1, 10, 10), 2, { gps: north(ISTANBUL, 40) });

    expect(chapterIds(segment([...city, ...away]))).toEqual([idsOf([...city, ...away])]);
  });

  it('keeps a chapter across midnight when the gap is under 1 h', () => {
    // prd 3.6.2: multi-day chapter
    const night = [...burst(may(1, 23, 50), 3), ...burst(may(2, 0, 20), 3)];

    expect(chapterIds(segment(night))).toEqual([idsOf(night)]);
  });
});

describe('segmentFirst / segmentLast', () => {
  it('return the first and last entries when the segment has several entries', () => {
    const items = burst(may(1, 8), 3);
    const [seg] = segment(items);

    expect(seg && segmentFirst(seg).item.id).toBe(items[0]?.id);
    expect(seg && segmentLast(seg).item.id).toBe(items[2]?.id);
  });

  it('segmentFirst throws E_INTERNAL when the segment is empty', () => {
    expect(() => segmentFirst({ entries: [] })).toThrow(
      expect.objectContaining({ code: 'E_INTERNAL' }),
    );
  });

  it('segmentLast throws E_INTERNAL when the segment is empty', () => {
    expect(() => segmentLast({ entries: [] })).toThrow(
      expect.objectContaining({ code: 'E_INTERNAL' }),
    );
  });
});

describe('chapterHasCarousel', () => {
  it('requires at least 3 kept photos when deciding on a carousel', () => {
    // prd 3.6.5
    expect(chapterHasCarousel(2)).toBe(false);
    expect(chapterHasCarousel(3)).toBe(true);
  });
});

describe('formatRuDateRange', () => {
  it('formats one day as "d MMMM" in the genitive', () => {
    // prd 3.6.4
    expect(formatRuDateRange(may(12, 9), may(12, 20))).toBe('12 мая');
  });

  it('formats days of one month as "d–d MMMM"', () => {
    // prd 3.6.4 multi-day
    expect(formatRuDateRange(may(12, 9), may(14, 20))).toBe('12–14 мая');
  });

  it('formats days of different months as "d MMMM – d MMMM"', () => {
    // prd 3.6.4 clarification: month change
    expect(formatRuDateRange(Date.UTC(2024, 3, 30, 12), may(2, 9))).toBe('30 апреля – 2 мая');
  });

  it('formats a range over new year without the year', () => {
    // prd 3.6.4 clarification: the year is never shown
    expect(formatRuDateRange(Date.UTC(2024, 11, 31, 22), Date.UTC(2025, 0, 2, 9))).toBe(
      '31 декабря – 2 января',
    );
  });

  it('treats the same day of different years as different months', () => {
    // prd 3.6.4 clarification: the year is never shown
    expect(formatRuDateRange(Date.UTC(2024, 4, 1), Date.UTC(2025, 4, 1))).toBe('1 мая – 1 мая');
  });

  it('orders the range when the wall times are reversed', () => {
    // prd 3.6.4 + 3.6.1: a westward flight can make the last item's wall time earlier than the first's
    expect(formatRuDateRange(may(14, 1), may(12, 23))).toBe('12–14 мая');
  });

  it('uses the genitive name of every month when formatting the first day of each month', () => {
    // prd 3.6.4 clarification: genitive month names from a fixed table
    const names = Array.from({ length: 12 }, (_, m) =>
      formatRuDateRange(Date.UTC(2024, m, 1), Date.UTC(2024, m, 1)),
    );

    expect(names).toEqual([
      '1 января',
      '1 февраля',
      '1 марта',
      '1 апреля',
      '1 мая',
      '1 июня',
      '1 июля',
      '1 августа',
      '1 сентября',
      '1 октября',
      '1 ноября',
      '1 декабря',
    ]);
    expect(RU_MONTHS_GENITIVE).toHaveLength(12);
  });
});

describe('chapterPlace', () => {
  function entries(points: ReadonlyArray<GeoPoint | null>): ChapterEntry[] {
    return points.map((gps, i) => entry(photo(may(1, 10, i), { gps })));
  }

  it('returns the most frequent city', () => {
    // prd 3.6.4
    const place = chapterPlace(entries([IZMIR, ISTANBUL, ISTANBUL]), GEO);

    expect(place).toEqual({ name: 'Стамбул', country: 'Турция' });
  });

  it('returns the city of the earliest item on a tie', () => {
    // prd 3.6.4 tie: earliest
    const place = chapterPlace(entries([ATHENS, ISTANBUL, ISTANBUL, ATHENS]), GEO);

    expect(place).toEqual({ name: 'Афины', country: 'Греция' });
  });

  it('prefers a city over more frequent country-only lookups', () => {
    // prd 3.6.4 + 3.10 clarification: city wins over country
    const place = chapterPlace(
      entries([THRACE_COUNTRYSIDE, THRACE_COUNTRYSIDE, THRACE_COUNTRYSIDE, IZMIR]),
      GEO,
    );

    expect(place).toEqual({ name: 'Измир', country: 'Турция' });
  });

  it('returns a country-only place when no item resolves to a city', () => {
    // prd 3.10: else country only
    const place = chapterPlace(entries([null, THRACE_COUNTRYSIDE, OPEN_SEA]), GEO);

    expect(place).toEqual({ name: null, country: 'Турция' });
  });

  it('returns the country of the earliest item when country-only lookups tie', () => {
    // prd 3.6.4 tie: earliest (country-only lookups, no city in the chapter)
    const place = chapterPlace(
      entries([GREEK_COUNTRYSIDE, THRACE_COUNTRYSIDE, THRACE_COUNTRYSIDE, GREEK_COUNTRYSIDE]),
      GEO,
    );

    expect(place).toEqual({ name: null, country: 'Греция' });
  });

  it('returns null when no item is geotagged', () => {
    // prd 3.6.4 "no GPS"
    expect(chapterPlace(entries([null, null]), GEO)).toBeNull();
  });

  it('returns null when no geotagged item resolves to a place', () => {
    // prd 3.10: farther → null
    expect(chapterPlace(entries([OPEN_SEA]), GEO)).toBeNull();
  });

  it('returns null when there is no geo dataset', () => {
    // prd 3.6.4: no dataset behaves as "no GPS"
    expect(chapterPlace(entries([ISTANBUL]), null)).toBeNull();
  });
});

describe('chapterTitle', () => {
  it('uses "{city}, {d MMMM}" for a city', () => {
    // prd 3.6.4
    const title = chapterTitle({ name: 'Стамбул', country: 'Турция' }, may(12, 9), may(12, 18), 1);

    expect(title).toBe('Стамбул, 12 мая');
  });

  it('uses "{city}, {d}–{d MMMM}" for a multi-day chapter', () => {
    // prd 3.6.4 multi-day
    const title = chapterTitle({ name: 'Стамбул', country: 'Турция' }, may(12, 9), may(14, 18), 1);

    expect(title).toBe('Стамбул, 12–14 мая');
  });

  it('uses the country name as the city for a country-only place', () => {
    // prd 3.6.4 + 3.10 clarification
    const title = chapterTitle({ name: null, country: 'Турция' }, may(12, 9), may(12, 9), 1);

    expect(title).toBe('Турция, 12 мая');
  });

  it('uses "День {n} · {d MMMM}" without a place', () => {
    // prd 3.6.4 no GPS
    expect(chapterTitle(null, may(3, 9), may(3, 18), 3)).toBe('День 3 · 3 мая');
  });
});

describe('placeName', () => {
  it('returns the city when the chapter has one', () => {
    // prd 3.6.4
    expect(placeName({ place: { name: 'Стамбул', country: 'Турция' } })).toBe('Стамбул');
  });

  it('returns the country when the chapter has no city', () => {
    // prd 3.6.4 + 3.10 country-only place
    expect(placeName({ place: { name: null, country: 'Турция' } })).toBe('Турция');
  });

  it('returns null when the chapter has no place', () => {
    // prd 3.6.4 no GPS
    expect(placeName({ place: null })).toBeNull();
  });
});

describe('hasPlaceName', () => {
  it('is true when one chapter has a country only', () => {
    // prd 3.22.6.3: a group with any place name lists places
    expect(hasPlaceName([{ place: null }, { place: { name: null, country: 'Турция' } }])).toBe(
      true,
    );
  });

  it('is false when no chapter has a place', () => {
    // prd 3.22.6.3: no place → «День {n}»
    expect(hasPlaceName([{ place: null }, { place: null }])).toBe(false);
  });

  it('is false for no chapters', () => {
    expect(hasPlaceName([])).toBe(false);
  });
});

describe('tripDayIndex', () => {
  it('counts calendar days from the first trip day starting at 1', () => {
    // prd 3.6.4
    expect(tripDayIndex(may(1, 23, 59), may(1, 0))).toBe(1);
    expect(tripDayIndex(may(2, 0), may(1, 23, 59))).toBe(2);
    expect(tripDayIndex(may(5, 12), may(1, 8))).toBe(5);
  });
});

describe('nameChapters', () => {
  function build(
    items: ReadonlyArray<ChapterItem>,
    fallbackOffsetMin = 0,
    geo: GeoDataset | null = GEO,
  ) {
    return nameChapters(segment(items, fallbackOffsetMin), { geo });
  }

  it('builds a draft with id, place, title, dates and photo/video ids', () => {
    // prd 3.6.4, prd 2.3
    const photos = burst(may(12, 10), 6, { gps: ISTANBUL });
    const clip = video(may(12, 10, 3), { gps: ISTANBUL });

    const [draft] = build([...photos, clip]);

    expect(draft).toEqual({
      id: `${CHAPTER_ID_PREFIX}${photos[0]?.id}`,
      title: 'Стамбул, 12 мая',
      place: { name: 'Стамбул', country: 'Турция' },
      dateFrom: may(12, 10),
      dateTo: may(12, 10, 5),
      itemIds: idsOf(photos),
      videoIds: [clip.id],
      photoCount: 6,
      hasCarousel: true,
      fromWallMs: may(12, 10),
      toWallMs: may(12, 10, 5),
      itemPlaces: Array.from({ length: 7 }, () => ({ name: 'Стамбул', country: 'Турция' })),
    });
  });

  it('produces drafts that fit the Chapter schema with ids that are never "summary"', () => {
    // prd 2.3: city, country-only, no-GPS and video-only chapters on separate days
    const drafts = build([
      ...burst(may(1, 10), 6, { gps: ISTANBUL }),
      ...burst(may(3, 10), 6, { gps: THRACE_COUNTRYSIDE }),
      ...burst(may(5, 10), 2),
      video(may(7, 10)),
    ]);

    expect(drafts.map((d) => d.place)).toEqual([
      { name: 'Стамбул', country: 'Турция' },
      { name: null, country: 'Турция' },
      null,
      null,
    ]);
    for (const {
      photoCount: _p,
      hasCarousel: _h,
      fromWallMs: _f,
      toWallMs: _t,
      itemPlaces: _i,
      ...draft
    } of drafts) {
      expect(draft.id).not.toBe(SUMMARY_KEY);
      expect(() => chapterSchema.parse({ ...draft, carousel: null, alternates: [] })).not.toThrow();
    }
    expect(new Set(drafts.map((d) => d.id)).size).toBe(drafts.length);
  });

  it('builds a draft without photos and carousel when the chapter has only a video', () => {
    // prd 3.6.5 + prd 2.3: 0 kept photos → carousel null, the video stays in the chapter
    const clip = video(may(1, 10));

    const [draft] = build([clip]);

    expect(draft).toMatchObject({
      photoCount: 0,
      hasCarousel: false,
      itemIds: [],
      videoIds: [clip.id],
      title: 'День 1 · 1 мая',
    });
  });

  it('builds one draft without carousel when the input is a single photo', () => {
    // prd 3.6.3 + 3.6.5: a lone chapter stays; 1 photo < 3 → no carousel
    const only = photo(may(1, 10));

    const drafts = build([only]);

    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      hasCarousel: false,
      itemIds: [only.id],
      title: 'День 1 · 1 мая',
    });
  });

  it('titles one chapter over three days when 3000 items are one minute apart', () => {
    // prd 1 + prd 3.6.4: 00:00 May 1 – 01:59 May 3, no GPS
    const drafts = build(burst(may(1, 0), 3000));

    expect(drafts.map((d) => d.title)).toEqual(['День 1 · 1–3 мая']);
    expect(drafts[0]?.photoCount).toBe(3000);
  });

  it('marks chapters with fewer than 3 kept photos as without carousel', () => {
    // prd 3.6.5: 2 photos + videos → carousel null, items still in the chapter
    const big = burst(may(1, 10), 6);
    const small = [...burst(may(2, 10), 2), video(may(2, 10, 5))];
    const three = burst(may(3, 10), 3);

    const drafts = build([...big, ...small, ...three]);

    expect(drafts.map((d) => d.hasCarousel)).toEqual([true, false, true]);
    expect(drafts[1]?.itemIds).toHaveLength(2);
    expect(drafts[1]?.videoIds).toHaveLength(1);
  });

  it('names chapters without GPS by trip day index counted in calendar days', () => {
    // prd 3.6.4: day 2 has no items, the third-day chapter is "День 3"
    const drafts = build([...burst(may(1, 10), 6), ...burst(may(3, 10), 6)]);

    expect(drafts.map((d) => d.title)).toEqual(['День 1 · 1 мая', 'День 3 · 3 мая']);
  });

  it('titles a multi-day chapter with a city by its date range', () => {
    // prd 3.6.4: 23:50 → 00:20 stays one chapter over two days
    const items = [
      ...burst(may(1, 23, 50), 3, { gps: ISTANBUL }),
      ...burst(may(2, 0, 20), 3, { gps: ISTANBUL }),
    ];

    expect(build(items).map((d) => d.title)).toEqual(['Стамбул, 1–2 мая']);
  });

  it('titles a multi-day chapter without GPS with the first day index', () => {
    // prd 3.6.4 clarification
    const items = [
      ...burst(may(1, 10), 6),
      ...burst(may(2, 23, 50), 3),
      ...burst(may(3, 0, 20), 3),
    ];

    expect(build(items).map((d) => d.title)).toEqual(['День 1 · 1 мая', 'День 2 · 2–3 мая']);
  });

  it('titles a chapter over a month change with both month names', () => {
    // prd 3.6.4 clarification
    const items = [
      ...burst(Date.UTC(2024, 3, 30, 23, 50), 3, { gps: ISTANBUL }),
      ...burst(may(1, 0, 20), 3, { gps: ISTANBUL }),
    ];

    expect(build(items).map((d) => d.title)).toEqual(['Стамбул, 30 апреля – 1 мая']);
  });

  it('dates titles by the local wall time of the item time zone', () => {
    // prd 3.6.1: 22:30 UTC on May 1 is 01:30 on May 2 at UTC+3
    const items = burst(may(1, 22, 30), 6, { tzOffsetMin: 180, gps: ISTANBUL });

    const [draft] = build(items);

    expect(draft?.title).toBe('Стамбул, 2 мая');
    expect(draft?.dateFrom).toBe(may(1, 22, 30));
  });

  it('dates titles with the fallback offset when tzOffsetMin is unknown', () => {
    // prd 3.6.1
    const items = burst(may(1, 22, 30), 6, { tzOffsetMin: null });

    expect(build(items, 180).map((d) => d.title)).toEqual(['День 1 · 2 мая']);
    expect(build(items, 0).map((d) => d.title)).toEqual(['День 1 · 1 мая']);
  });

  it('uses the country name when the chapter has only country-level lookups', () => {
    // prd 3.10 clarification
    const drafts = build(burst(may(1, 10), 6, { gps: THRACE_COUNTRYSIDE }));

    expect(drafts[0]?.title).toBe('Турция, 1 мая');
    expect(drafts[0]?.place).toEqual({ name: null, country: 'Турция' });
  });

  it('falls back to the day index when there is no geo dataset', () => {
    // prd 3.6.4: no place → "День {n} · {d MMMM}"
    const drafts = build(burst(may(1, 10), 6, { gps: ISTANBUL }), 0, null);

    expect(drafts[0]?.title).toBe('День 1 · 1 мая');
    expect(drafts[0]?.place).toBeNull();
  });

  it('dates the title by the min/max wall time when a middle item is on a later wall day', () => {
    // prd 3.6.4 + 3.6.1: the middle item is 20:30 UTC at UTC+4 → 00:30 on May 2 (30 min gaps)
    const items = [
      photo(may(1, 20), { gps: ISTANBUL }),
      photo(may(1, 20, 30), { tzOffsetMin: 240, gps: ISTANBUL }),
      ...burst(may(1, 21), 4, { gps: ISTANBUL }),
    ];

    const drafts = build(items);

    expect(drafts.map((d) => d.title)).toEqual(['Стамбул, 1–2 мая']);
    expect(drafts[0]?.fromWallMs).toBe(may(1, 20));
    expect(drafts[0]?.toWallMs).toBe(may(2, 0, 30));
  });

  it('counts the trip day from the earliest wall time of the chapter, not its first item', () => {
    // prd 3.6.4 + 3.6.1: the second chapter starts 00:10 May 3, a later item is 23:20 May 2 (UTC−1)
    const first = burst(may(1, 10), 6);
    const second = [
      photo(may(3, 0, 10)),
      photo(may(3, 0, 20), { tzOffsetMin: -60 }),
      ...burst(may(3, 0, 30), 4),
    ];

    const drafts = build([...first, ...second]);

    expect(drafts.map((d) => d.title)).toEqual(['День 1 · 1 мая', 'День 2 · 2–3 мая']);
    expect(drafts[1]?.fromWallMs).toBe(may(2, 23, 20));
    expect(drafts[1]?.toWallMs).toBe(may(3, 0, 33));
  });

  it('lists the place of every resolved geotagged item in capture order', () => {
    // prd 3.7b.8 input: per-item places; no GPS and unresolved lookups are skipped
    const items = [
      photo(may(1, 10), { gps: IZMIR }),
      photo(may(1, 10, 1), { gps: null }),
      photo(may(1, 10, 2), { gps: THRACE_COUNTRYSIDE }),
      photo(may(1, 10, 3), { gps: OPEN_SEA }),
      video(may(1, 10, 4), { gps: ISTANBUL }),
      photo(may(1, 10, 5), { gps: IZMIR }),
    ];

    const [draft] = build(items);

    expect(draft?.itemPlaces).toEqual([
      { name: 'Измир', country: 'Турция' },
      { name: null, country: 'Турция' },
      { name: 'Стамбул', country: 'Турция' },
      { name: 'Измир', country: 'Турция' },
    ]);
    expect(draft?.place).toEqual({ name: 'Измир', country: 'Турция' });
  });

  it('lists no item places when there is no geo dataset', () => {
    // prd 3.7b.8 input: no dataset → no per-item places
    const [draft] = build(burst(may(1, 10), 6, { gps: ISTANBUL }), 0, null);

    expect(draft?.itemPlaces).toEqual([]);
  });

  it('returns no drafts when there are no segments', () => {
    // prd 3.6.4: one draft per chapter
    expect(nameChapters([], { geo: GEO })).toEqual([]);
  });

  it('is deterministic when the input order is reversed', () => {
    // prd 3.6.1 + 3.6.4: same items → same drafts
    const items = [
      ...burst(may(1, 10), 6, { gps: ISTANBUL }),
      ...burst(may(2, 10), 2, { gps: IZMIR }),
    ];

    expect(build([...items].reverse())).toEqual(build(items));
  });
});
