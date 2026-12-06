/**
 * Conversion between `<input type="date">` values (`YYYY-MM-DD`) and the request `dateRange`
 * (prd 2.1, 3.1.7): local wall time written as UTC ms, both ends inclusive —
 * `{ fromWallMs: Date.UTC(y1, m1, d1), toWallMs: Date.UTC(y2, m2, d2 + 1) - 1 }` (core
 * `dateRangeSchema`). An empty end is open: the earliest / latest representable date.
 */
import type { DateRange } from '@trip-pack/core';

/** ECMAScript Date limits (±8.64e15 ms): an open end of the range. */
export const OPEN_FROM_WALL_MS = -8_640_000_000_000_000;
export const OPEN_TO_WALL_MS = 8_640_000_000_000_000;

const DAY_MS = 86_400_000;
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function dayStartMs(day: string): number | null {
  const match = DAY_PATTERN.exec(day);
  if (match === null) return null;
  const [, y, m, d] = match;
  return Date.UTC(Number(y), Number(m) - 1, Number(d));
}

/**
 * `dateRange` from two date-input values; both empty (or unparsable) → null ("all dates").
 * The result is not validated (`from` after `to` is reported by the settings validation).
 */
export function dateRangeFromDays(fromDay: string, toDay: string): DateRange | null {
  const from = dayStartMs(fromDay);
  const to = dayStartMs(toDay);
  if (from === null && to === null) return null;
  return {
    fromWallMs: from ?? OPEN_FROM_WALL_MS,
    toWallMs: to === null ? OPEN_TO_WALL_MS : to + DAY_MS - 1,
  };
}

function dayOf(wallMs: number): string {
  return new Date(wallMs).toISOString().slice(0, 10);
}

/** Date-input values of a `dateRange` (open ends → empty strings). */
export function daysFromDateRange(range: DateRange | null): { from: string; to: string } {
  if (range === null) return { from: '', to: '' };
  return {
    from: range.fromWallMs <= OPEN_FROM_WALL_MS ? '' : dayOf(range.fromWallMs),
    to: range.toWallMs >= OPEN_TO_WALL_MS ? '' : dayOf(range.toWallMs),
  };
}
