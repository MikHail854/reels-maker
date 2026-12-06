import type { ExcludedItem, TripPlan } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import {
  chapterDates,
  chapterSuspects,
  excludedCounts,
  nearDuplicateIds,
  visibleUndated,
} from './chapterInfo';

const DAY = 86_400_000;
const MAY_12 = Date.UTC(2026, 4, 12, 10);

type Plan = Pick<TripPlan, 'chapters' | 'excluded' | 'suspects' | 'undated'>;

function chapter(id: string, itemIds: string[], dateFrom: number, dateTo: number) {
  return {
    id,
    title: id,
    place: null,
    dateFrom,
    dateTo,
    itemIds,
    videoIds: [],
    carousel: null,
    alternates: [],
  };
}

function plan(excluded: ExcludedItem[], extra: Partial<Plan> = {}): Plan {
  return {
    chapters: [
      chapter('c1', ['a', 'b'], MAY_12, MAY_12 + 3_600_000),
      chapter('c2', ['c'], MAY_12 + DAY, MAY_12 + DAY),
    ],
    excluded,
    suspects: [],
    undated: [],
    ...extra,
  };
}

const at = (ms: number) => ({ capturedAt: ms, tzOffsetMin: 0 });

describe('chapterDates', () => {
  it('formats the local wall range of the chapter when items span two days', () => {
    // prd 3.6.4 date format, prd 3.6.1 local wall time
    const items = new Map([
      ['a', at(MAY_12)],
      ['b', at(MAY_12 + 2 * DAY)],
    ]);

    const text = chapterDates({ itemIds: ['a', 'b'], videoIds: [] }, items, () => 0);

    expect(text).toBe('12–14 мая');
  });

  it('uses the item offset rather than the browser zone', () => {
    const items = new Map([['a', { capturedAt: Date.UTC(2026, 4, 12, 22), tzOffsetMin: 180 }]]);

    const text = chapterDates({ itemIds: ['a'], videoIds: [] }, items, () => 0);

    expect(text).toBe('13 мая');
  });
});

describe('excludedCounts', () => {
  it('counts a near-duplicate for the chapter of its winner', () => {
    // prd 3.11.1 counts (excluded)
    const p = plan([{ itemId: 'x', reason: 'near_duplicate', duplicateOf: 'c' }]);

    const counts = excludedCounts(p, new Map([['x', { capturedAt: MAY_12 }]]));

    expect(counts.get('c2')).toBe(1);
    expect(counts.get('c1')).toBe(0);
  });

  it('counts other reasons by the chapter time span', () => {
    const p = plan([{ itemId: 'y', reason: 'blurry' }]);

    const counts = excludedCounts(p, new Map([['y', { capturedAt: MAY_12 + 60_000 }]]));

    expect(counts.get('c1')).toBe(1);
  });

  it('follows a duplicate of a duplicate to the kept item', () => {
    const p = plan([
      { itemId: 'x', reason: 'near_duplicate', duplicateOf: 'a' },
      { itemId: 'z', reason: 'exact_duplicate', duplicateOf: 'x' },
    ]);

    const counts = excludedCounts(p, new Map());

    expect(counts.get('c1')).toBe(2);
  });

  it('skips items outside every chapter span', () => {
    const p = plan([{ itemId: 'y', reason: 'out_of_range' }]);

    const counts = excludedCounts(p, new Map([['y', { capturedAt: 0 }]]));

    expect([...counts.values()]).toEqual([0, 0]);
  });
});

describe('chapterSuspects', () => {
  it('lists the suspects of the chapter only', () => {
    // prd 3.11.6 per-chapter group
    const p = plan([], {
      suspects: [
        { itemId: 'b', reason: 'document' },
        { itemId: 'c', reason: 'document' },
      ],
    });

    expect(chapterSuspects({ itemIds: ['a', 'b'] }, p)).toEqual(['b']);
  });
});

describe('visibleUndated', () => {
  it('hides undated items that were excluded later', () => {
    const p = plan([{ itemId: 'u2', reason: 'screenshot' }], { undated: ['u1', 'u2'] });

    expect(visibleUndated(p)).toEqual(['u1']);
  });
});

describe('nearDuplicateIds', () => {
  it('returns only near-duplicate exclusions', () => {
    const p = plan([
      { itemId: 'n', reason: 'near_duplicate', duplicateOf: 'a' },
      { itemId: 'e', reason: 'exact_duplicate', duplicateOf: 'a' },
    ]);

    expect([...nearDuplicateIds(p)]).toEqual(['n']);
  });
});
