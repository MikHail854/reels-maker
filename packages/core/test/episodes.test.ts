import { beforeEach, describe, expect, it } from 'vitest';

import { decodeGeoDataset, EARTH_RADIUS_KM, type GeoDataset } from '../src/chapters/geo';
import { CHAPTER_ID_PREFIX, dayPart, nameChapters } from '../src/chapters/naming';
import { buildPlan } from '../src/plan/buildPlan';
import {
  type ChapterEntry,
  type ChapterItem,
  type ChapterSegment,
  isEpisodeBoundary,
  segmentChapters,
} from '../src/chapters/segment';
import type { GeoPoint, PhotoItem, VideoItem } from '../src/types/media';
import { makeOverrides, makePhoto, makeVideo, resetFactories } from './factories';
import { encodeGeoDataset } from './geoFixture';

const S = 1000;
const M = 60_000;
/** Degrees of latitude per km along a meridian (same sphere as haversineKm). */
const DEG_PER_KM = 180 / (Math.PI * EARTH_RADIUS_KM);

const ISTANBUL: GeoPoint = { lat: 41.0082, lon: 28.9784 };

const GEO: GeoDataset = decodeGeoDataset(
  encodeGeoDataset({
    countries: ['Турция'],
    cities: [{ name: 'Стамбул', ...ISTANBUL, country: 0 }],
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

/** Capture time one minute after the last item. */
function after(items: ReadonlyArray<ChapterItem>, gapMs = M): number {
  return (items[items.length - 1]?.capturedAt ?? 0) + gapMs;
}

function entry(item: ChapterItem): ChapterEntry {
  return { item, wallMs: item.capturedAt + (item.tzOffsetMin ?? 0) * M };
}

function segment(items: ReadonlyArray<ChapterItem>): ChapterSegment[] {
  return segmentChapters(items, { fallbackOffsetMin: 0 });
}

function chapterIds(segments: ReadonlyArray<ChapterSegment>): string[][] {
  return segments.map((s) => s.entries.map((e) => e.item.id));
}

function idsOf(items: ReadonlyArray<ChapterItem>): string[] {
  return items.map((i) => i.id);
}

function titles(items: ReadonlyArray<ChapterItem>, geo: GeoDataset | null = GEO): string[] {
  return nameChapters(segment(items), { geo }).map((d) => d.title);
}

beforeEach(() => {
  resetFactories();
});

describe('isEpisodeBoundary', () => {
  it('keeps one episode when the gap is 29 min 59 s', () => {
    // prd 3.18.1.1: gap ≥ 30 min
    const a = entry(photo(may(1, 10)));
    const b = entry(photo(may(1, 10, 30) - S));

    expect(isEpisodeBoundary(a, b, null)).toBe(false);
  });

  it('splits when the gap is exactly 30 min', () => {
    // prd 3.18.1.1: gap ≥ 30 min
    const a = entry(photo(may(1, 10)));
    const b = entry(photo(may(1, 10, 30)));

    expect(isEpisodeBoundary(a, b, null)).toBe(true);
  });

  it('splits when b is 1.5 km from the last geotagged item and the gap is 10 min', () => {
    // prd 3.18.1.1: distance ≥ 1.5 km and gap ≥ 10 min
    const a = entry(photo(may(1, 10), { gps: ISTANBUL }));
    const b = entry(photo(may(1, 10, 10), { gps: north(ISTANBUL, 1.500_001) }));

    expect(isEpisodeBoundary(a, b, ISTANBUL)).toBe(true);
  });

  it('keeps one episode when b is 1.49 km away with a 10 min gap', () => {
    // prd 3.18.1.1: distance ≥ 1.5 km
    const a = entry(photo(may(1, 10), { gps: ISTANBUL }));
    const b = entry(photo(may(1, 10, 10), { gps: north(ISTANBUL, 1.49) }));

    expect(isEpisodeBoundary(a, b, ISTANBUL)).toBe(false);
  });

  it('keeps one episode when b is 2 km away but the gap is 9 min 59 s', () => {
    // prd 3.18.1.1: a moving vehicle does not split on every frame
    const a = entry(photo(may(1, 10), { gps: ISTANBUL }));
    const b = entry(photo(may(1, 10, 10) - S, { gps: north(ISTANBUL, 2) }));

    expect(isEpisodeBoundary(a, b, ISTANBUL)).toBe(false);
  });

  it('ignores distance when b has no GPS', () => {
    // prd 3.18.1.1: "b is geotagged"
    const a = entry(photo(may(1, 10), { gps: ISTANBUL }));
    const b = entry(photo(may(1, 10, 15)));

    expect(isEpisodeBoundary(a, b, north(ISTANBUL, 5))).toBe(false);
  });

  it('ignores distance when no geotagged item precedes b', () => {
    // prd 3.18.1.1: "the last geotagged item before b exists"
    const a = entry(photo(may(1, 10)));
    const b = entry(photo(may(1, 10, 15), { gps: ISTANBUL }));

    expect(isEpisodeBoundary(a, b, null)).toBe(false);
  });
});

describe('segmentChapters episodes', () => {
  it('does not split a chapter with exactly 40 kept photos', () => {
    // prd 3.18.1: split only with > 40 kept photos
    const a = burst(may(1, 10), 20);
    const b = burst(may(1, 11), 20);

    const chapters = segment([...a, ...b]);

    expect(chapterIds(chapters)).toEqual([idsOf([...a, ...b])]);
    expect(chapters[0]?.episode).toBeNull();
  });

  it('splits a chapter with 41 kept photos at a 30 min gap', () => {
    // prd 3.18.1.1 + 3.18.1.3: two episodes of 20 and 21 photos
    const a = burst(may(1, 10), 20);
    const b = burst(after(a, 30 * M), 21);

    const chapters = segment([...a, ...b]);

    expect(chapterIds(chapters)).toEqual([idsOf(a), idsOf(b)]);
    expect(chapters.map((c) => c.episode)).toEqual([
      { group: 0, index: 0, count: 2 },
      { group: 0, index: 1, count: 2 },
    ]);
  });

  it('keeps a dense chapter whole when the largest gap is 29 min', () => {
    // prd 3.18.1.1: gap ≥ 30 min
    const a = burst(may(1, 10), 20);
    const b = burst(after(a, 29 * M), 21);

    const chapters = segment([...a, ...b]);

    expect(chapterIds(chapters)).toEqual([idsOf([...a, ...b])]);
    expect(chapters[0]?.episode).toBeNull();
  });

  it('does not count videos as photos for the 40-photo threshold', () => {
    // prd 3.18.1: videos do not count (40 photos + 5 videos stay one chapter)
    const a = burst(may(1, 10), 20);
    const clips = [1, 2, 3, 4, 5].map((i) => video(after(a, i * M)));
    const b = burst(after(clips, 30 * M), 20);

    const chapters = segment([...a, ...clips, ...b]);

    expect(chapters).toHaveLength(1);
    expect(chapters[0]?.episode).toBeNull();
  });

  it('keeps videos in the episode they were captured in', () => {
    // prd 3.18.1.3: each episode gets its own videoIds
    const a = burst(may(1, 10), 20);
    const clip = video(after(a, 30 * M));
    const b = burst(after([clip]), 21);

    const chapters = segment([...b, clip, ...a]);

    expect(chapterIds(chapters)).toEqual([idsOf(a), idsOf([clip, ...b])]);
  });

  it('splits at a 2 km move after a 12 min gap', () => {
    // prd 3.18.1.1: distance ≥ 1.5 km and gap ≥ 10 min
    const a = burst(may(1, 10), 20, { gps: ISTANBUL });
    const b = burst(after(a, 12 * M), 21, { gps: north(ISTANBUL, 2) });

    expect(chapterIds(segment([...a, ...b]))).toEqual([idsOf(a), idsOf(b)]);
  });

  it('does not split frames from a moving vehicle 2 km apart every 2 min', () => {
    // prd 3.18.1.1: gap < 10 min → the distance rule does not apply
    const items = Array.from({ length: 50 }, (_, i) =>
      photo(may(1, 10) + i * 2 * M, { gps: north(ISTANBUL, 2 * i) }),
    );

    const chapters = segment(items);

    expect(chapterIds(chapters)).toEqual([idsOf(items)]);
    expect(chapters[0]?.episode).toBeNull();
  });

  it('measures the distance from the last geotagged item when items without GPS are between', () => {
    // prd 3.18.1.1: g = last geotagged item before b; the gap is a→b (a has no GPS)
    const a = burst(may(1, 10), 20, { gps: ISTANBUL });
    const noGps = burst(after(a), 3);
    const b = burst(after(noGps, 12 * M), 20, { gps: north(ISTANBUL, 2) });

    const chapters = segment([...a, ...noGps, ...b]);

    expect(chapterIds(chapters)).toEqual([idsOf([...a, ...noGps]), idsOf(b)]);
  });

  it('merges a small episode into the time-closer next episode', () => {
    // prd 3.18.1.2: < 12 photos; 35 min to the next vs 40 min to the previous
    const a = burst(may(1, 10), 20);
    const small = burst(after(a, 40 * M), 5);
    const c = burst(after(small, 35 * M), 20);

    expect(chapterIds(segment([...a, ...small, ...c]))).toEqual([
      idsOf(a),
      idsOf([...small, ...c]),
    ]);
  });

  it('merges a small episode into the previous episode when both gaps tie', () => {
    // prd 3.18.1.2: tie → previous
    const a = burst(may(1, 10), 20);
    const small = burst(after(a, 40 * M), 5);
    const c = burst(after(small, 40 * M), 20);

    expect(chapterIds(segment([...a, ...small, ...c]))).toEqual([
      idsOf([...a, ...small]),
      idsOf(c),
    ]);
  });

  it('merges an episode of 11 photos and videos because videos do not count', () => {
    // prd 3.18.1.2: < 12 kept photos (videos do not count)
    const a = burst(may(1, 10), 30);
    const smallPhotos = burst(after(a, 30 * M), 11);
    const clips = [1, 2, 3].map((i) => video(after(smallPhotos, i * M)));

    expect(chapterIds(segment([...a, ...smallPhotos, ...clips]))).toEqual([
      idsOf([...a, ...smallPhotos, ...clips]),
    ]);
  });

  it('keeps an episode of exactly 12 photos', () => {
    // prd 3.18.1.2: < 12 merges, 12 stays
    const a = burst(may(1, 10), 30);
    const b = burst(after(a, 30 * M), 12);

    expect(chapterIds(segment([...a, ...b]))).toEqual([idsOf(a), idsOf(b)]);
  });

  it('leaves the chapter unsplit when small episodes merge down to one episode', () => {
    // prd 3.18.1.2–3: the first small episode merges first, the merged one is still small and
    // merges again; one episode left → the chapter is not split
    const a = burst(may(1, 10), 5);
    const b = burst(after(a, 31 * M), 5);
    const c = burst(after(b, 60 * M), 35);

    const chapters = segment([...a, ...b, ...c]);

    expect(chapterIds(chapters)).toEqual([idsOf([...a, ...b, ...c])]);
    expect(chapters[0]?.episode).toBeNull();
  });

  it('numbers groups by the parent chapter index among the merged chapters', () => {
    // prd 3.18.1.3: an unsplit chapter on May 1, a split chapter on May 2
    const day1 = burst(may(1, 10), 6);
    const a = burst(may(2, 10), 20);
    const b = burst(after(a, 30 * M), 21);

    const chapters = segment([...day1, ...a, ...b]);

    expect(chapters.map((c) => c.episode)).toEqual([
      null,
      { group: 1, index: 0, count: 2 },
      { group: 1, index: 1, count: 2 },
    ]);
  });

  it('returns the same episodes whatever the input order', () => {
    // prd 3.18.1.5: deterministic
    const a = burst(may(1, 10), 20, { gps: ISTANBUL });
    const b = burst(after(a, 12 * M), 15, { gps: north(ISTANBUL, 2) });
    const c = burst(after(b, 45 * M), 14);
    const items = [...a, ...b, ...c];

    const forward = segment(items);
    const backward = segment([...items].reverse());

    expect(backward).toEqual(forward);
    expect(forward).toHaveLength(3);
  });
});

describe('segmentChapters adaptive split', () => {
  it('does not cut an episode of exactly 60 photos', () => {
    // prd 3.18.1.2a: cut only with > 60 kept photos; a 41–60 chapter without a 30 min gap stays
    const a = burst(may(1, 10), 30);
    const b = burst(after(a, 20 * M), 30);

    const chapters = segment([...a, ...b]);

    expect(chapterIds(chapters)).toEqual([idsOf([...a, ...b])]);
    expect(chapters[0]?.episode).toBeNull();
  });

  it('cuts an episode of 61 photos at a gap of exactly 10 min', () => {
    // prd 3.18.1.2a: > 60 photos, gap ≥ 10 min
    const a = burst(may(1, 10), 30);
    const b = burst(after(a, 10 * M), 31);

    const chapters = segment([...a, ...b]);

    expect(chapterIds(chapters)).toEqual([idsOf(a), idsOf(b)]);
    expect(chapters.map((c) => c.episode)).toEqual([
      { group: 0, index: 0, count: 2 },
      { group: 0, index: 1, count: 2 },
    ]);
  });

  it('does not cut at a gap of 9 min 59 s', () => {
    // prd 3.18.1.2a: gap ≥ 10 min
    const a = burst(may(1, 10), 35);
    const b = burst(after(a, 10 * M - S), 35);

    const chapters = segment([...a, ...b]);

    expect(chapterIds(chapters)).toEqual([idsOf([...a, ...b])]);
    expect(chapters[0]?.episode).toBeNull();
  });

  it('cuts at the largest eligible gap', () => {
    // prd 3.18.1.2a: 20 min beats 15 min → 50 + 25
    const a = burst(may(1, 10), 25);
    const b = burst(after(a, 15 * M), 25);
    const c = burst(after(b, 20 * M), 25);

    expect(chapterIds(segment([...a, ...b, ...c]))).toEqual([idsOf([...a, ...b]), idsOf(c)]);
  });

  it('skips a larger gap that leaves fewer than 12 photos on a side', () => {
    // prd 3.18.1.2a: the 25 min gap leaves 11 photos before it → cut at the 15 min gap
    const a = burst(may(1, 10), 11);
    const b = burst(after(a, 25 * M), 40);
    const c = burst(after(b, 15 * M), 30);

    expect(chapterIds(segment([...a, ...b, ...c]))).toEqual([idsOf([...a, ...b]), idsOf(c)]);
  });

  it('cuts at the earliest gap when the largest gaps tie', () => {
    // prd 3.18.1.2a: tie → the earliest gap
    const a = burst(may(1, 10), 25);
    const b = burst(after(a, 20 * M), 25);
    const c = burst(after(b, 20 * M), 25);

    expect(chapterIds(segment([...a, ...b, ...c]))).toEqual([idsOf(a), idsOf([...b, ...c])]);
  });

  it('cuts both parts again until each has at most 60 photos', () => {
    // prd 3.18.1.2a: 120 photos → 40 + 80 at the 20 min gap → the 80 cut at the 15 min gap
    const a = burst(may(1, 10), 40);
    const b = burst(after(a, 20 * M), 40);
    const c = burst(after(b, 15 * M), 40);

    const chapters = segment([...a, ...b, ...c]);

    expect(chapterIds(chapters)).toEqual([idsOf(a), idsOf(b), idsOf(c)]);
    expect(chapters.map((ch) => ch.episode)).toEqual([
      { group: 0, index: 0, count: 3 },
      { group: 0, index: 1, count: 3 },
      { group: 0, index: 2, count: 3 },
    ]);
  });

  it('keeps a part of more than 60 photos when it has no valid gap', () => {
    // prd 3.18.1.2a: no such gap → the episode stays
    const a = burst(may(1, 10), 70);
    const b = burst(after(a, 20 * M), 20);

    expect(chapterIds(segment([...a, ...b]))).toEqual([idsOf(a), idsOf(b)]);
  });

  it('cuts an episode of more than 60 photos left by the 30 min split', () => {
    // prd 3.18.1.1 → 3.18.1.2a: [20 | 70] after step 1, the 70 cut at its 15 min gap
    const a = burst(may(1, 10), 20);
    const b = burst(after(a, 30 * M), 35);
    const c = burst(after(b, 15 * M), 35);

    expect(chapterIds(segment([...a, ...b, ...c]))).toEqual([idsOf(a), idsOf(b), idsOf(c)]);
  });

  it('measures gaps between all items including videos', () => {
    // prd 3.18.1.2a: a video halfway through the 12 min photo gap leaves two 6 min gaps
    const a = burst(may(1, 10), 31);
    const clip = video(after(a, 6 * M));
    const b = burst(after([clip], 6 * M), 31);

    const chapters = segment([...a, clip, ...b]);

    expect(chapterIds(chapters)).toEqual([idsOf([...a, clip, ...b])]);
    expect(chapters[0]?.episode).toBeNull();
  });

  it('does not count videos as photos for the 12-photo sides', () => {
    // prd 3.18.1.2a: 11 photos + 5 videos before the only gap → no valid cut
    const a = burst(may(1, 10), 11);
    const clips = [1, 2, 3, 4, 5].map((i) => video(after(a, i * M)));
    const b = burst(after(clips, 15 * M), 50);

    const chapters = segment([...a, ...clips, ...b]);

    expect(chapterIds(chapters)).toEqual([idsOf([...a, ...clips, ...b])]);
    expect(chapters[0]?.episode).toBeNull();
  });

  it('does not count videos as photos for the 60-photo limit', () => {
    // prd 3.18.1.2a: 60 photos + 5 videos stay one episode
    const a = burst(may(1, 10), 30);
    const clips = [1, 2, 3, 4, 5].map((i) => video(after(a, i * M)));
    const b = burst(after(clips, 15 * M), 30);

    expect(segment([...a, ...clips, ...b])).toHaveLength(1);
  });
});

describe('dayPart', () => {
  it.each([
    [4, 59, 'ночь'],
    [5, 0, 'утро'],
    [11, 59, 'утро'],
    [12, 0, 'день'],
    [16, 59, 'день'],
    [17, 0, 'вечер'],
    [22, 59, 'вечер'],
    [23, 0, 'ночь'],
    [0, 0, 'ночь'],
  ])('returns the part of %i:%i as %s', (hh, mm, part) => {
    // prd 3.18.1.4: утро 05:00–11:59, день 12:00–16:59, вечер 17:00–22:59, ночь 23:00–04:59
    expect(dayPart(may(1, hh, mm))).toBe(part);
  });
});

describe('nameChapters episodes', () => {
  it('adds the part of the day to each episode title', () => {
    // prd 3.18.1.4: morning, afternoon and evening episodes of one chapter
    const morning = burst(may(4, 10), 20, { gps: ISTANBUL });
    const afternoon = burst(may(4, 13), 20, { gps: ISTANBUL });
    const evening = burst(may(4, 17), 20, { gps: ISTANBUL });

    expect(titles([...morning, ...afternoon, ...evening])).toEqual([
      'Стамбул, 4 мая · утро',
      'Стамбул, 4 мая · день',
      'Стамбул, 4 мая · вечер',
    ]);
  });

  it('numbers episodes of one chapter that share a part', () => {
    // prd 3.18.1.4: "{part}, часть {k}" in time order among the colliding episodes
    const noon = burst(may(4, 12), 20, { gps: ISTANBUL });
    const later = burst(may(4, 13), 20, { gps: ISTANBUL });
    const evening = burst(may(4, 17), 20, { gps: ISTANBUL });

    expect(titles([...noon, ...later, ...evening])).toEqual([
      'Стамбул, 4 мая · день, часть 1',
      'Стамбул, 4 мая · день, часть 2',
      'Стамбул, 4 мая · вечер',
    ]);
  });

  it('resolves part collisions only inside one split chapter', () => {
    // prd 3.18.1.4: "several episodes of the same split chapter"
    const day1 = [...burst(may(1, 10), 20), ...burst(may(1, 13), 21)];
    const day2 = [...burst(may(2, 10), 20), ...burst(may(2, 13), 21)];

    expect(titles([...day1, ...day2], null)).toEqual([
      'День 1 · 1 мая · утро',
      'День 1 · 1 мая · день',
      'День 2 · 2 мая · утро',
      'День 2 · 2 мая · день',
    ]);
  });

  it('takes the part from the local wall time of the first item', () => {
    // prd 3.18.1.4: 09:00 and 11:00 UTC at UTC+3 are 12:00 and 14:00 local → both день
    const a = burst(may(1, 9), 20, { tzOffsetMin: 180 });
    const b = burst(may(1, 11), 21, { tzOffsetMin: 180 });

    expect(titles([...a, ...b], null)).toEqual([
      'День 1 · 1 мая · день, часть 1',
      'День 1 · 1 мая · день, часть 2',
    ]);
  });

  it('names the episodes of an adaptively cut chapter with parts and part numbers', () => {
    // prd 3.18.1.2a + 3.18.1.4: 144 photos without a 30 min gap → 3 episodes
    const a = burst(may(4, 10), 48, { gps: ISTANBUL });
    const b = burst(after(a, 13 * M), 48, { gps: ISTANBUL });
    const c = burst(after(b, 15 * M), 48, { gps: ISTANBUL });

    expect(titles([...a, ...b, ...c])).toEqual([
      'Стамбул, 4 мая · утро, часть 1',
      'Стамбул, 4 мая · утро, часть 2',
      'Стамбул, 4 мая · день',
    ]);
  });

  it('keeps the 3.6.4 title of a dense chapter that was not split', () => {
    // prd 3.18.1.4: chapters that were not split keep the 3.6.4 title
    expect(titles(burst(may(4, 10), 60, { gps: ISTANBUL }))).toEqual(['Стамбул, 4 мая']);
  });

  it('keeps the chapter id on the first episode and ids the others by their first item', () => {
    // prd 3.18.1.6 + 3.6.4: chapter:<first item id>
    const a = burst(may(1, 10), 20);
    const clip = video(after(a, 30 * M));
    const b = burst(after([clip]), 21);

    const drafts = nameChapters(segment([...a, clip, ...b]), { geo: null });

    expect(drafts.map((d) => d.id)).toEqual([
      `${CHAPTER_ID_PREFIX}${a[0]?.id}`,
      `${CHAPTER_ID_PREFIX}${clip.id}`,
    ]);
    expect(drafts.map((d) => [d.photoCount, d.videoIds.length])).toEqual([
      [20, 0],
      [21, 1],
    ]);
  });
});

describe('Chapter.part', () => {
  it('sets the part of each episode and none for an unsplit chapter', () => {
    // prd 3.22.6.7: Chapter.part = "{part}" / "{part}, часть {k}" of the episode split (prd 3.18.1.4)
    const noon = burst(may(4, 12), 20, { gps: ISTANBUL });
    const later = burst(may(4, 13), 20, { gps: ISTANBUL });
    const evening = burst(may(4, 17), 20, { gps: ISTANBUL });
    const nextDay = burst(may(5, 10), 5, { gps: ISTANBUL });

    const drafts = nameChapters(segment([...noon, ...later, ...evening, ...nextDay]), { geo: GEO });

    expect(drafts.map((d) => d.part)).toEqual([
      'день, часть 1',
      'день, часть 2',
      'вечер',
      undefined,
    ]);
    expect('part' in (drafts[3] ?? {})).toBe(false);
  });

  it('is carried into the built plan chapters', () => {
    // prd 3.22.6.7: buildPlan copies the part; unsplit chapters have no part key
    const morning = burst(may(1, 10), 20, { features: null });
    const afternoon = burst(may(1, 13), 21, { features: null });
    const nextDay = burst(may(2, 10), 4, { features: null });

    const plan = buildPlan({
      items: [...morning, ...afternoon, ...nextDay],
      preExcluded: [],
      undated: [],
      settings: { carouselSize: 3, look: 'natural', seed: 7 },
      geo: null,
      fallbackOffsetMin: 0,
      overrides: makeOverrides(),
    });

    expect(plan.chapters.map((c) => c.part)).toEqual(['утро', 'день', undefined]);
    expect(plan.chapters[2] !== undefined && 'part' in plan.chapters[2]).toBe(false);
  });
});
