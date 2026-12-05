import type { DateRange } from '../types/request';

/** Milliseconds per minute. */
const MS_PER_MIN = 60_000;
/** Milliseconds per day. */
const MS_PER_DAY = 86_400_000;
/** Largest plausible UTC offset (UTC−12 … UTC+14), in minutes. */
const MAX_OFFSET_MIN = 14 * 60;
/** Capture times before 1972 are camera clock defaults (epoch 0, 1904), not real dates. */
const MIN_PLAUSIBLE_YEAR = 1972;

/**
 * UTC offset of the browser time zone at a given instant, in minutes east of UTC
 * (`-new Date(epochMs).getTimezoneOffset()` in the browser). Injected by the caller because core
 * has no time zone access (reels-conventions §1).
 */
export type OffsetResolver = (epochMs: number) => number;

/** The part of a media item that defines its capture time (prd 2.2). */
export type CaptureTime = {
  /** Capture instant, epoch ms UTC. */
  readonly capturedAt: number;
  /** Offset of local time from UTC in minutes, null when unknown. */
  readonly tzOffsetMin: number | null;
};

/**
 * Local wall-clock time of capture written as UTC ms (`Date.UTC(y, m, d, hh, mm, ss)`) —
 * the time base of `dateRange` (prd 3.1.7) and of day boundaries (prd 3.6.1, 3.6.2).
 * Uses the item's own `tzOffsetMin`; when it is unknown, the browser offset (a fixed number, or a
 * resolver evaluated at the capture instant, which handles DST).
 *
 * @param fallbackOffsetMin minutes east of UTC, or a resolver of the browser offset
 */
export function toLocalWallMs(
  item: CaptureTime,
  fallbackOffsetMin: number | OffsetResolver,
): number {
  const offsetMin =
    item.tzOffsetMin ??
    (typeof fallbackOffsetMin === 'number'
      ? fallbackOffsetMin
      : fallbackOffsetMin(item.capturedAt));
  return item.capturedAt + offsetMin * MS_PER_MIN;
}

/**
 * True when a local wall time lies in the inclusive range (prd 3.1.7); `null` range = all dates.
 *
 * @param wallMs local wall-time ms, see {@link toLocalWallMs}
 */
export function inDateRange(wallMs: number, range: DateRange | null): boolean {
  if (range === null) return true;
  return wallMs >= range.fromWallMs && wallMs <= range.toWallMs;
}

/**
 * Local calendar day number of a wall time (days since 1970-01-01 of the wall clock); two items
 * are on the same local day when the numbers match (prd 3.6.2, 3.6.3).
 */
export function localDayNumber(wallMs: number): number {
  return Math.floor(wallMs / MS_PER_DAY);
}

function wallMsFromParts(parts: ReadonlyArray<number>): number | null {
  const [y = 0, mo = 0, d = 0, h = 0, mi = 0, s = 0, ms = 0] = parts;
  if (y < MIN_PLAUSIBLE_YEAR || mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || s > 59) {
    return null;
  }
  const wall = Date.UTC(y, mo - 1, d, h, mi, s, ms);
  // Reject overflowing dates such as 2026-02-31 (Date.UTC silently rolls them over).
  return new Date(wall).getUTCDate() === d ? wall : null;
}

/** Fraction digits ("5", "50", "123456") → whole milliseconds. */
function fractionToMs(digits: string | undefined): number {
  if (digits === undefined || digits === '') return 0;
  return Math.floor(Number(`0.${digits}`) * 1000);
}

/**
 * Parses an EXIF `DateTimeOriginal` (`"YYYY:MM:DD HH:MM:SS"`, local wall time without a zone)
 * into wall-time ms (prd 3.1.6). Returns null for empty/zero/implausible (< 1972) values.
 *
 * @param subSec optional EXIF `SubSecTimeOriginal` digits (fraction of a second)
 */
export function parseExifDateTime(text: string, subSec?: string): number | null {
  const m = /^\s*(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(text);
  if (!m) return null;
  const parts = m.slice(1, 7).map(Number);
  const sub = subSec?.trim();
  return wallMsFromParts([
    ...parts,
    fractionToMs(sub !== undefined && /^\d+$/.test(sub) ? sub : ''),
  ]);
}

/**
 * Parses a UTC offset (`"+02:00"`, `"-0530"`, `"+09"`, `"Z"`) into minutes east of UTC
 * (EXIF `OffsetTimeOriginal`, prd 3.1.6). Returns null when malformed or beyond ±14 h.
 */
export function parseUtcOffsetMin(text: string): number | null {
  const t = text.trim();
  if (t === 'Z') return 0;
  // Minutes are optional, but a colon must be followed by them ("+02:" is rejected).
  const m = /^([+-])(\d{2})(?::?(\d{2}))?$/.exec(t);
  if (!m) return null;
  const minutes = Number(m[2]) * 60 + Number(m[3] ?? '0');
  if (Number(m[3] ?? '0') > 59 || minutes > MAX_OFFSET_MIN) return null;
  return m[1] === '-' ? -minutes : minutes;
}

/** An instant with the UTC offset it was written in. */
export type ZonedInstant = { readonly epochMs: number; readonly offsetMin: number };

/**
 * Parses an ISO 8601 date-time that carries an explicit offset (e.g. QuickTime
 * `com.apple.quicktime.creationdate` `"2026-07-14T18:30:00+0200"`). Returns null when the offset
 * is missing — a zone-less value is ambiguous.
 */
export function parseIsoWithOffset(text: string): ZonedInstant | null {
  const m =
    /^\s*(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?\s*(Z|[+-]\d{2}:?\d{2}|[+-]\d{2})\s*$/.exec(
      text,
    );
  if (!m) return null;
  const wall = wallMsFromParts([...m.slice(1, 7).map(Number), fractionToMs(m[7])]);
  const offsetMin = parseUtcOffsetMin(m[8] ?? '');
  if (wall === null || offsetMin === null) return null;
  return { epochMs: wall - offsetMin * MS_PER_MIN, offsetMin };
}

/** True when an epoch ms is a plausible capture time (year ≥ 1972), not a zeroed camera clock. */
export function isPlausibleCaptureTime(epochMs: number): boolean {
  return Number.isFinite(epochMs) && new Date(epochMs).getUTCFullYear() >= MIN_PLAUSIBLE_YEAR;
}
