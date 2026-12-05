import { describe, expect, it } from 'vitest';

import {
  inDateRange,
  isPlausibleCaptureTime,
  localDayNumber,
  parseExifDateTime,
  parseIsoWithOffset,
  parseUtcOffsetMin,
  toLocalWallMs,
} from '../src/time/localWall';

const H = 3_600_000;

describe('toLocalWallMs', () => {
  it('adds the item offset when tzOffsetMin is known', () => {
    // prd 3.1.7: 2026-07-14 16:30 UTC captured at +02:00 → wall 18:30
    const item = { capturedAt: Date.UTC(2026, 6, 14, 16, 30), tzOffsetMin: 120 };

    const wall = toLocalWallMs(item, -300);

    expect(wall).toBe(Date.UTC(2026, 6, 14, 18, 30));
  });

  it('uses a numeric fallback offset when tzOffsetMin is null', () => {
    const item = { capturedAt: Date.UTC(2026, 6, 14, 12), tzOffsetMin: null };

    const wall = toLocalWallMs(item, -300);

    expect(wall).toBe(Date.UTC(2026, 6, 14, 7));
  });

  it('evaluates a resolver at the capture instant when tzOffsetMin is null', () => {
    const item = { capturedAt: Date.UTC(2026, 0, 1), tzOffsetMin: null };
    const seen: number[] = [];

    const wall = toLocalWallMs(item, (ms) => {
      seen.push(ms);
      return 60;
    });

    expect(seen).toEqual([item.capturedAt]);
    expect(wall).toBe(Date.UTC(2026, 0, 1, 1));
  });
});

describe('inDateRange', () => {
  const range = { fromWallMs: Date.UTC(2026, 6, 1), toWallMs: Date.UTC(2026, 6, 11) - 1 };

  it('accepts everything when the range is null', () => {
    expect(inDateRange(0, null)).toBe(true);
  });

  it('includes both ends when the wall time equals a bound', () => {
    // prd 3.1.7 inclusive range
    expect(inDateRange(range.fromWallMs, range)).toBe(true);
    expect(inDateRange(range.toWallMs, range)).toBe(true);
  });

  it('rejects wall times outside the range', () => {
    expect(inDateRange(range.fromWallMs - 1, range)).toBe(false);
    expect(inDateRange(range.toWallMs + 1, range)).toBe(false);
  });

  it('filters by local wall time, not by the UTC instant', () => {
    // prd 3.1.7: 23:30 on Jul 10 in Tokyo is 14:30 UTC; with offset it stays inside Jul 1–10.
    const item = { capturedAt: Date.UTC(2026, 6, 10, 14, 30), tzOffsetMin: 540 };

    const wall = toLocalWallMs(item, 0);

    expect(inDateRange(wall, range)).toBe(true);
    expect(inDateRange(wall + 1 * H, range)).toBe(false);
  });
});

describe('localDayNumber', () => {
  it('returns the same number for times of one wall-clock day', () => {
    expect(localDayNumber(Date.UTC(2026, 6, 14, 0, 0))).toBe(
      localDayNumber(Date.UTC(2026, 6, 14, 23, 59, 59, 999)),
    );
  });

  it('changes at wall-clock midnight', () => {
    expect(localDayNumber(Date.UTC(2026, 6, 15))).toBe(
      localDayNumber(Date.UTC(2026, 6, 14, 23, 59)) + 1,
    );
  });
});

describe('parseExifDateTime', () => {
  it('parses EXIF colon format into wall ms', () => {
    expect(parseExifDateTime('2026:07:14 18:30:05')).toBe(Date.UTC(2026, 6, 14, 18, 30, 5));
  });

  it('adds SubSecTimeOriginal as milliseconds when given', () => {
    expect(parseExifDateTime('2026:07:14 18:30:05', '25')).toBe(
      Date.UTC(2026, 6, 14, 18, 30, 5, 250),
    );
  });

  it('ignores a non-numeric SubSecTimeOriginal', () => {
    expect(parseExifDateTime('2026:07:14 18:30:05', 'xx')).toBe(Date.UTC(2026, 6, 14, 18, 30, 5));
  });

  it('returns null when the date is the last second before 1972', () => {
    // prd 3.1.6: pre-1972 times are zeroed camera clocks (MIN_PLAUSIBLE_YEAR = 1972)
    expect(parseExifDateTime('1971:12:31 23:59:59')).toBeNull();
  });

  it('parses the date when it is the first second of 1972', () => {
    expect(parseExifDateTime('1972:01:01 00:00:00')).toBe(Date.UTC(1972, 0, 1));
  });

  it('returns null for zeroed or implausible dates', () => {
    expect(parseExifDateTime('0000:00:00 00:00:00')).toBeNull();
    expect(parseExifDateTime('1970:01:01 00:00:00')).toBeNull();
    expect(parseExifDateTime('2026:02:31 10:00:00')).toBeNull();
    expect(parseExifDateTime('2026:13:01 10:00:00')).toBeNull();
    expect(parseExifDateTime('2026:07:14 24:00:00')).toBeNull();
    expect(parseExifDateTime('garbage')).toBeNull();
  });
});

describe('parseUtcOffsetMin', () => {
  it('parses signed offsets with and without colon', () => {
    expect(parseUtcOffsetMin('+02:00')).toBe(120);
    expect(parseUtcOffsetMin('-05:30')).toBe(-330);
    expect(parseUtcOffsetMin('+0545')).toBe(345);
    expect(parseUtcOffsetMin('+09')).toBe(540);
    expect(parseUtcOffsetMin('Z')).toBe(0);
  });

  it('returns null for malformed or out-of-range offsets', () => {
    expect(parseUtcOffsetMin('')).toBeNull();
    expect(parseUtcOffsetMin('02:00')).toBeNull();
    expect(parseUtcOffsetMin('+15:00')).toBeNull();
    expect(parseUtcOffsetMin('+02:75')).toBeNull();
  });

  it('returns null for a trailing colon without minutes', () => {
    expect(parseUtcOffsetMin('+02:')).toBeNull();
  });

  it('accepts ±14:00 when the offset is at the plausible limit', () => {
    // prd 3.1.6: UTC−12 … UTC+14 (Kiribati +14)
    expect(parseUtcOffsetMin('+14:00')).toBe(840);
    expect(parseUtcOffsetMin('-14:00')).toBe(-840);
  });

  it('returns null when the offset is one minute beyond ±14:00', () => {
    expect(parseUtcOffsetMin('+14:01')).toBeNull();
    expect(parseUtcOffsetMin('-14:01')).toBeNull();
  });
});

describe('parseIsoWithOffset', () => {
  it('returns the UTC instant and the offset of a zoned value', () => {
    expect(parseIsoWithOffset('2026-07-14T18:30:00+0200')).toEqual({
      epochMs: Date.UTC(2026, 6, 14, 16, 30),
      offsetMin: 120,
    });
  });

  it('keeps fractional seconds and Z offsets', () => {
    expect(parseIsoWithOffset('2026-07-14T18:30:00.5Z')).toEqual({
      epochMs: Date.UTC(2026, 6, 14, 18, 30, 0, 500),
      offsetMin: 0,
    });
  });

  it('returns null when the value has no offset or is invalid', () => {
    expect(parseIsoWithOffset('2026-07-14T18:30:00')).toBeNull();
    expect(parseIsoWithOffset('2026-02-30T18:30:00Z')).toBeNull();
  });
});

describe('isPlausibleCaptureTime', () => {
  it('rejects the instant when it is the last millisecond of 1971', () => {
    // prd 3.1.6: MIN_PLAUSIBLE_YEAR = 1972
    expect(isPlausibleCaptureTime(Date.UTC(1971, 11, 31, 23, 59, 59, 999))).toBe(false);
  });

  it('accepts the instant when it is the start of 1972', () => {
    expect(isPlausibleCaptureTime(Date.UTC(1972, 0, 1))).toBe(true);
  });

  it('rejects zeroed camera clocks and accepts real dates', () => {
    expect(isPlausibleCaptureTime(0)).toBe(false);
    expect(isPlausibleCaptureTime(Number.NaN)).toBe(false);
    expect(isPlausibleCaptureTime(Date.UTC(2026, 0, 1))).toBe(true);
  });
});
