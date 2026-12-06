import { beforeEach, describe, expect, it } from 'vitest';

import { type CaptureTime, formatWallDate, spanWallRange, tripDateRange } from '../src/index';
import { makeChapter, makePlan, resetFactories } from './factories';

const HOUR_MS = 3_600_000;

describe('spanWallRange', () => {
  it('returns null when there are no ranges', () => {
    expect(spanWallRange([])).toBeNull();
  });

  it('takes the min start and max end when ranges are not chronological', () => {
    const ranges = [
      { fromWallMs: 50, toWallMs: 60 },
      { fromWallMs: 10, toWallMs: 20 },
      { fromWallMs: 30, toWallMs: 90 },
    ];

    expect(spanWallRange(ranges)).toEqual({ fromWallMs: 10, toWallMs: 90 });
  });
});

describe('tripDateRange', () => {
  beforeEach(() => resetFactories());

  it('uses each item local wall time when the trip crosses time zones (prd 2.4)', () => {
    // 2024-05-12 23:30 UTC = 13 May 02:30 in UTC+3; 2024-05-14 20:00 UTC = 14 May 15:00 in UTC−5.
    const first: CaptureTime = { capturedAt: Date.UTC(2024, 4, 12, 23, 30), tzOffsetMin: 180 };
    const last: CaptureTime = { capturedAt: Date.UTC(2024, 4, 14, 20), tzOffsetMin: -300 };
    const plan = makePlan({
      chapters: [
        makeChapter(1, { photoCount: 1, overrides: { itemIds: ['a'] } }),
        makeChapter(2, { photoCount: 0, videoCount: 1, overrides: { videoIds: ['v'] } }),
      ],
    });

    const range = tripDateRange(
      plan,
      new Map([
        ['a', first],
        ['v', last],
      ]),
      0,
    );

    expect(range).toEqual({
      fromWallMs: Date.UTC(2024, 4, 13, 2, 30),
      toWallMs: Date.UTC(2024, 4, 14, 15),
    });
  });

  it('applies the fallback offset when an item has no tzOffsetMin (prd 3.6.1)', () => {
    const item: CaptureTime = { capturedAt: Date.UTC(2024, 4, 12, 22), tzOffsetMin: null };
    const plan = makePlan({
      chapters: [makeChapter(1, { photoCount: 1, overrides: { itemIds: ['a'] } })],
    });

    const range = tripDateRange(plan, new Map([['a', item]]), (epochMs) => (epochMs > 0 ? 120 : 0));

    expect(range?.fromWallMs).toBe(Date.UTC(2024, 4, 12, 22) + 2 * HOUR_MS);
  });

  it('returns null when no chapter item is known', () => {
    const plan = makePlan();

    expect(tripDateRange(plan, new Map(), 0)).toBeNull();
  });
});

describe('formatWallDate', () => {
  it('formats the wall clock date as YYYY-MM-DD without zone conversion', () => {
    expect(formatWallDate(Date.UTC(2024, 0, 5, 23, 59))).toBe('2024-01-05');
  });
});
