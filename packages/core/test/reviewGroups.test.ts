import { describe, expect, it } from 'vitest';

import {
  type CaptureTime,
  type Chapter,
  chapterStartWallResolver,
  fullTitle,
  groupOfCarousel,
  type PlanOverrides,
  planOverridesSchema,
  type Place,
  publicationOrder,
  reviewGroups,
  shortTitle,
  SUMMARY_KEY,
  tripPlanSchema,
  type TripPlan,
} from '../src/index';
import { makeChapter, makeOverrides, makePlan, makeSummary } from './factories';

const M = 60_000;

/** 2024-05-`day` `hh:mm` UTC. */
function may(day: number, hh: number, mm = 0): number {
  return Date.UTC(2024, 4, day, hh, mm);
}

/** Start wall with a fixed offset (no item offsets). */
const utc = chapterStartWallResolver(new Map(), 0);

type ChapterSpec = {
  readonly dateFrom: number;
  readonly photoCount?: number;
  readonly place?: Place | null;
  readonly title?: string;
  readonly part?: string;
  readonly dateTo?: number;
};

/** Chapters `chapter-1…` from specs (≥ 3 photos → carousel, default 4). */
function chapters(specs: ReadonlyArray<ChapterSpec>): Chapter[] {
  return specs.map((spec, i) => {
    const base = makeChapter(i + 1, {
      dateFrom: spec.dateFrom,
      photoCount: spec.photoCount ?? 4,
      overrides: {
        place: spec.place === undefined ? null : spec.place,
        ...(spec.title === undefined ? {} : { title: spec.title }),
        ...(spec.part === undefined ? {} : { part: spec.part }),
      },
    });
    return spec.dateTo === undefined ? base : { ...base, dateTo: spec.dateTo };
  });
}

function plan(specs: ReadonlyArray<ChapterSpec>, withSummary = false): TripPlan {
  const chs = chapters(specs);
  return makePlan({ chapters: chs, summary: withSummary ? makeSummary(chs) : null });
}

function city(name: string): Place {
  return { name, country: 'Турция' };
}

/** `count` single-chapter days, one chapter per day. */
function days(count: number): ChapterSpec[] {
  return Array.from({ length: count }, (_, i) => ({ dateFrom: may(1, 10) + i * 86_400_000 }));
}

function numbers(p: TripPlan, o: PlanOverrides = makeOverrides()): Array<[string, string | null]> {
  return publicationOrder(p, o, utc).map((e) => [e.key, e.number]);
}

function keysOf(p: TripPlan, o: PlanOverrides): string[][] {
  return reviewGroups(p, o, utc).groups.map((g) => [...g.carouselKeys]);
}

describe('reviewGroups', () => {
  it('groups chapters by the local day of dateFrom in plan order', () => {
    // prd 3.22.6.3: one group per local calendar day, label `День {n} · {d MMMM}`
    const p = plan([{ dateFrom: may(1, 10) }, { dateFrom: may(1, 15) }, { dateFrom: may(2, 9) }]);

    const { groups } = reviewGroups(p, makeOverrides(), utc);

    expect(groups.map((g) => [g.label, g.dayIndex, [...g.chapterIds]])).toEqual([
      ['День 1 · 1 мая', 1, ['chapter-1', 'chapter-2']],
      ['День 2 · 2 мая', 2, ['chapter-3']],
    ]);
    expect(groups[0]?.dateWallMs).toBe(Date.UTC(2024, 4, 1));
  });

  it('uses the local wall time, not UTC, for the day of a late-evening chapter', () => {
    // prd 3.22.6.3 + 3.6.1: 23:30 local at UTC−2 is 01:30 UTC of the next day → still 1 мая
    const p = plan([{ dateFrom: may(1, 10) }, { dateFrom: may(2, 1, 30) }]);
    const items = new Map<string, CaptureTime>([
      ['ch1-p1', { capturedAt: may(1, 10), tzOffsetMin: -120 }],
      ['ch2-p1', { capturedAt: may(2, 1, 30), tzOffsetMin: -120 }],
    ]);

    const { groups } = reviewGroups(p, makeOverrides(), chapterStartWallResolver(items, 0));

    expect(groups.map((g) => [g.label, [...g.chapterIds]])).toEqual([
      ['День 1 · 1 мая', ['chapter-1', 'chapter-2']],
    ]);
  });

  it('groups a multi-day chapter by its start day and counts empty days in n', () => {
    // prd 3.22.6.3 + 3.6.4: chapter 1 runs 1–2 May; chapter 2 on 4 May is День 4
    const p = plan([{ dateFrom: may(1, 22), dateTo: may(2, 9) }, { dateFrom: may(4, 10) }]);

    const { groups } = reviewGroups(p, makeOverrides(), utc);

    expect(groups.map((g) => [g.label, [...g.chapterIds]])).toEqual([
      ['День 1 · 1 мая', ['chapter-1']],
      ['День 4 · 4 мая', ['chapter-2']],
    ]);
  });

  it('titles a group with its two distinct places and «и ещё k» for the rest', () => {
    // prd 3.22.6.3: distinct place names in order, at most 2, then « и ещё {k}»
    const p = plan([
      { dateFrom: may(1, 8), place: city('Стамбул') },
      { dateFrom: may(1, 10), place: city('Измир') },
      { dateFrom: may(1, 12), place: city('Стамбул') },
      { dateFrom: may(1, 14), place: { name: null, country: 'Греция' } },
      { dateFrom: may(1, 16), place: city('Афины') },
    ]);

    const { groups } = reviewGroups(p, makeOverrides(), utc);

    expect(groups[0]?.title).toBe('Стамбул · Измир и ещё 2');
  });

  it('titles a group with exactly two places without «и ещё»', () => {
    // prd 3.22.6.3: city, else country; chapters without a place are skipped
    const p = plan([
      { dateFrom: may(1, 8), place: { name: null, country: 'Турция' } },
      { dateFrom: may(1, 10), place: null },
      { dateFrom: may(1, 12), place: city('Стамбул') },
    ]);

    expect(reviewGroups(p, makeOverrides(), utc).groups[0]?.title).toBe('Турция · Стамбул');
  });

  it('titles a group without places `День {n}`', () => {
    // prd 3.22.6.3: no place → `День {n}`
    const p = plan([{ dateFrom: may(1, 8) }, { dateFrom: may(3, 8), place: null }]);

    expect(reviewGroups(p, makeOverrides(), utc).groups.map((g) => g.title)).toEqual([
      'День 1',
      'День 3',
    ]);
  });

  it('lists only chapters with a carousel as carousels and counts all photos', () => {
    // prd 3.22.6.3: chapters without a carousel are not shown; photo count of the group
    const p = plan([
      { dateFrom: may(1, 8), photoCount: 2 },
      { dateFrom: may(1, 10), photoCount: 5 },
      { dateFrom: may(2, 10), photoCount: 1 },
    ]);

    const { groups } = reviewGroups(p, makeOverrides(), utc);

    expect(groups.map((g) => [[...g.carouselKeys], g.photoCount])).toEqual([
      [['chapter-2'], 7],
      [[], 1],
    ]);
  });

  it('reports the summary key only when the plan has a summary', () => {
    // prd 3.22.6.2: «Итоги поездки» is the first entry when the summary exists
    const specs = [{ dateFrom: may(1, 8) }, { dateFrom: may(2, 8) }];

    expect(reviewGroups(plan(specs, true), makeOverrides(), utc).summaryKey).toBe(SUMMARY_KEY);
    expect(reviewGroups(plan(specs), makeOverrides(), utc).summaryKey).toBeNull();
  });

  it('puts carouselOrder keys first within their group, the rest in plan order', () => {
    // prd 3.22.6.6: listed keys first in their relative order, the rest after in plan order
    const p = plan([{ dateFrom: may(1, 8) }, { dateFrom: may(1, 10) }, { dateFrom: may(1, 12) }]);
    const o = makeOverrides({ carouselOrder: ['chapter-3', 'chapter-1'] });

    expect(keysOf(p, o)).toEqual([['chapter-3', 'chapter-1', 'chapter-2']]);
  });

  it('never moves a carousel to another group', () => {
    // prd 3.22.6.6: reorder only within the group; a day-2 key listed first stays in day 2
    const p = plan([{ dateFrom: may(1, 8) }, { dateFrom: may(1, 10) }, { dateFrom: may(2, 8) }]);
    const o = makeOverrides({ carouselOrder: ['chapter-3', 'chapter-2'] });

    expect(keysOf(p, o)).toEqual([['chapter-2', 'chapter-1'], ['chapter-3']]);
  });

  it('ignores unknown, summary, carousel-less and duplicate keys', () => {
    // prd 3.22.6.6: unknown keys are ignored (duplicates bypass the schema here)
    const p = plan(
      [
        { dateFrom: may(1, 8) },
        { dateFrom: may(1, 10), photoCount: 2 },
        { dateFrom: may(1, 12) },
        { dateFrom: may(2, 8) },
      ],
      true,
    );
    const o = makeOverrides({
      carouselOrder: ['nope', SUMMARY_KEY, 'chapter-2', 'chapter-3', 'chapter-3', 'chapter-1'],
    });

    expect(keysOf(p, o)).toEqual([['chapter-3', 'chapter-1'], ['chapter-4']]);
  });
});

describe('groupOfCarousel', () => {
  it('returns the group of a carousel key and null for unknown keys and the summary', () => {
    // prd 3.22.6.6: what the web move builder needs (group + its effective order)
    const p = plan([{ dateFrom: may(1, 8) }, { dateFrom: may(2, 8) }], true);
    const layout = reviewGroups(p, makeOverrides(), utc);

    expect(groupOfCarousel(layout, 'chapter-2')?.key).toBe(layout.groups[1]?.key);
    expect(groupOfCarousel(layout, SUMMARY_KEY)).toBeNull();
    expect(groupOfCarousel(layout, 'nope')).toBeNull();
  });
});

describe('publicationOrder', () => {
  it('numbers the summary 00 and the carousels 01… in effective order', () => {
    // prd 3.22.6.6: summary = 00, then 1, 2… zero-padded to 2 digits
    const p = plan(
      [{ dateFrom: may(1, 8) }, { dateFrom: may(1, 10) }, { dateFrom: may(2, 8) }],
      true,
    );
    const o = makeOverrides({ carouselOrder: ['chapter-2'] });

    const entries = publicationOrder(p, o, utc);

    expect(entries.map((e) => [e.key, e.chapterId, e.number])).toEqual([
      [SUMMARY_KEY, null, '00'],
      ['chapter-2', 'chapter-2', '01'],
      ['chapter-1', 'chapter-1', '02'],
      ['chapter-3', 'chapter-3', '03'],
    ]);
    expect(entries.map((e) => e.groupKey)).toEqual([
      SUMMARY_KEY,
      entries[1]?.groupKey,
      entries[1]?.groupKey,
      reviewGroups(p, o, utc).groups[1]?.key,
    ]);
  });

  it('leaves excluded carousels unnumbered and does not count them', () => {
    // prd 3.22.6.6 + 3.22.6.8: excludedFromExport → no number, the next one continues
    const p = plan(
      [{ dateFrom: may(1, 8) }, { dateFrom: may(1, 10) }, { dateFrom: may(2, 8) }],
      true,
    );
    const o = makeOverrides({
      carousels: {
        'chapter-1': { excludedFromExport: true },
        [SUMMARY_KEY]: { excludedFromExport: true },
      },
    });

    expect(numbers(p, o)).toEqual([
      [SUMMARY_KEY, null],
      ['chapter-1', null],
      ['chapter-2', '01'],
      ['chapter-3', '02'],
    ]);
  });

  it('skips chapters without a carousel', () => {
    // prd 3.22.6.3: chapters without a carousel are not shown, so not numbered
    const p = plan([{ dateFrom: may(1, 8), photoCount: 2 }, { dateFrom: may(2, 8) }]);

    expect(numbers(p)).toEqual([['chapter-2', '01']]);
  });

  it('keeps 2 digits with 99 numbered carousels', () => {
    // prd 3.22.6.6: 3 digits only when the largest number > 99
    const p = plan(days(99));

    const all = numbers(p);

    expect(all[0]?.[1]).toBe('01');
    expect(all[98]?.[1]).toBe('99');
  });

  it('pads every number of the trip to 3 digits when there are more than 99', () => {
    // prd 3.22.6.6: pad all numbers of the trip (summary too) to the same width
    const p = plan(days(100), true);

    const all = numbers(p);

    expect(all[0]).toEqual([SUMMARY_KEY, '000']);
    expect(all[1]?.[1]).toBe('001');
    expect(all[100]?.[1]).toBe('100');
  });

  it('counts the width from numbered carousels only', () => {
    // prd 3.22.6.6: 100 carousels with one excluded → largest number 99 → 2 digits
    const p = plan(days(100));
    const o = makeOverrides({ carousels: { 'chapter-1': { excludedFromExport: true } } });

    const all = numbers(p, o);

    expect(all[1]?.[1]).toBe('01');
    expect(all[99]?.[1]).toBe('99');
  });
});

describe('shortTitle', () => {
  const [ch] = chapters([{ dateFrom: may(1, 8), place: city('Стамбул'), title: 'Стамбул, 1 мая' }]);
  const chapter = ch as Chapter;

  it('returns the title override first', () => {
    // prd 3.22.6.7: the `title` override wins
    expect(shortTitle({ kind: 'chapter', chapter, dayIndex: 1 }, { title: 'Свой' })).toBe('Свой');
  });

  it('returns the capitalised episode part', () => {
    // prd 3.22.6.7: «Утро», «День, часть 1»
    const episode = { ...chapter, part: 'день, часть 1' };

    expect(shortTitle({ kind: 'chapter', chapter: episode, dayIndex: 1 }, undefined)).toBe(
      'День, часть 1',
    );
  });

  it('returns the place name: city, else country', () => {
    // prd 3.22.6.7: the chapter's place name
    const countryOnly = { ...chapter, place: { name: null, country: 'Турция' } };

    expect(shortTitle({ kind: 'chapter', chapter, dayIndex: 1 }, {})).toBe('Стамбул');
    expect(shortTitle({ kind: 'chapter', chapter: countryOnly, dayIndex: 1 }, {})).toBe('Турция');
  });

  it('returns `День {n}` without a place', () => {
    // prd 3.22.6.7: else `День {n}`
    const noPlace = { ...chapter, place: null };

    expect(shortTitle({ kind: 'chapter', chapter: noPlace, dayIndex: 3 }, undefined)).toBe(
      'День 3',
    );
  });

  it('returns «Итоги поездки» for the summary unless renamed', () => {
    // prd 3.22.6.7: the summary: «Итоги поездки» (or its title override)
    expect(shortTitle({ kind: 'summary' }, undefined)).toBe('Итоги поездки');
    expect(shortTitle({ kind: 'summary' }, { title: 'Лучшее' })).toBe('Лучшее');
  });
});

describe('fullTitle', () => {
  const [ch] = chapters([{ dateFrom: may(1, 8), title: 'Стамбул, 1 мая · утро', part: 'утро' }]);
  const target = { kind: 'chapter', chapter: ch as Chapter, dayIndex: 1 } as const;

  it('returns the chapter title or its override', () => {
    // prd 3.22.6.7 + 3.22.7.3: folders use the full title
    expect(fullTitle(target, undefined)).toBe('Стамбул, 1 мая · утро');
    expect(fullTitle(target, { title: 'Свой' })).toBe('Свой');
  });

  it('returns «Итоги поездки» for the summary unless renamed', () => {
    // prd 3.22.7.3: summary folder «Итоги поездки»
    expect(fullTitle({ kind: 'summary' }, undefined)).toBe('Итоги поездки');
    expect(fullTitle({ kind: 'summary' }, { title: 'Лучшее' })).toBe('Лучшее');
  });
});

describe('chapterStartWallResolver', () => {
  it('uses the start item offset, else the fallback offset', () => {
    // prd 3.6.1: item tzOffsetMin first, browser offset for unknown items
    const [a, b] = chapters([{ dateFrom: may(1, 8) }, { dateFrom: may(2, 8) }]);
    const items = new Map<string, CaptureTime>([
      ['ch1-p1', { capturedAt: may(1, 8), tzOffsetMin: 180 }],
      ['ch1-p2', { capturedAt: may(1, 8) + M, tzOffsetMin: 60 }],
    ]);

    const wall = chapterStartWallResolver(items, 120);

    expect(wall(a as Chapter)).toBe(may(1, 11));
    expect(wall(b as Chapter)).toBe(may(2, 10));
  });
});

describe('schema', () => {
  it('accepts carouselOrder absent or with unique keys', () => {
    // prd 3.22.6.6: optional, overrides version stays 1
    expect(planOverridesSchema.safeParse(makeOverrides()).success).toBe(true);
    expect(
      planOverridesSchema.safeParse(makeOverrides({ carouselOrder: ['chapter-1', 'nope'] }))
        .success,
    ).toBe(true);
  });

  it('rejects duplicate or empty carouselOrder keys', () => {
    // prd 3.22.6.6: non-empty unique strings
    expect(
      planOverridesSchema.safeParse(makeOverrides({ carouselOrder: ['a', 'b', 'a'] })).success,
    ).toBe(false);
    expect(planOverridesSchema.safeParse(makeOverrides({ carouselOrder: [''] })).success).toBe(
      false,
    );
  });

  it('keeps Chapter.part and rejects an empty part', () => {
    // prd 3.22.6.7: Chapter.part?: string, plan version stays 1
    const withPart = plan([{ dateFrom: may(1, 8), part: 'утро' }]);
    const empty = plan([{ dateFrom: may(1, 8), part: '' }]);

    const parsed = tripPlanSchema.safeParse(withPart);

    expect(parsed.success && parsed.data.chapters[0]?.part).toBe('утро');
    expect(tripPlanSchema.safeParse(empty).success).toBe(false);
  });
});
