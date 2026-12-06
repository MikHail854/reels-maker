import { describe, expect, it } from 'vitest';

import {
  dateRangeFromDays,
  daysFromDateRange,
  OPEN_FROM_WALL_MS,
  OPEN_TO_WALL_MS,
} from './dateRange';

describe('dateRangeFromDays', () => {
  it('returns null when both ends are empty', () => {
    expect(dateRangeFromDays('', '')).toBeNull();
  });

  it('covers whole days inclusively in wall-time ms when both ends are set', () => {
    // prd 2.1 / 3.1.7: local wall time as UTC ms, inclusive
    const range = dateRangeFromDays('2026-07-14', '2026-07-15');

    expect(range).toEqual({
      fromWallMs: Date.UTC(2026, 6, 14),
      toWallMs: Date.UTC(2026, 6, 16) - 1,
    });
  });

  it('leaves the other end open when only one end is set', () => {
    expect(dateRangeFromDays('2026-07-14', '')).toEqual({
      fromWallMs: Date.UTC(2026, 6, 14),
      toWallMs: OPEN_TO_WALL_MS,
    });
    expect(dateRangeFromDays('', '2026-07-14')?.fromWallMs).toBe(OPEN_FROM_WALL_MS);
  });
});

describe('daysFromDateRange', () => {
  it('round-trips the date-input values when converted back', () => {
    const range = dateRangeFromDays('2026-01-31', '2026-02-02');

    expect(daysFromDateRange(range)).toEqual({ from: '2026-01-31', to: '2026-02-02' });
  });

  it('gives empty values for open ends and null', () => {
    expect(daysFromDateRange(null)).toEqual({ from: '', to: '' });
    expect(daysFromDateRange(dateRangeFromDays('', '2026-02-02'))).toEqual({
      from: '',
      to: '2026-02-02',
    });
  });
});
