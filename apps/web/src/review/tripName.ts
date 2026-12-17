/**
 * Default trip name (prd 3.22.7.4): `{place}, {month}` — place = the most frequent country of the
 * chapters (else city, else «Поездка»); month = the nominative month of the trip's first day
 * («май»), «май–июнь» when the trip spans two months, «{first}–{last}» for more; the year is
 * appended only when it differs from the current year (passed in: core stays clock-free, the
 * screen reads the clock once when the review opens). The name typed in the save-all dialog is
 * kept in the trip overrides (`PlanOverrides.tripName`) and wins over the default.
 */
import type { Chapter, ChapterStartWall, PlanOverrides } from '@trip-pack/core';

import { type MessageKey, t } from '../app/i18n/ru';

const MONTH_KEYS: ReadonlyArray<MessageKey> = [
  'month.0',
  'month.1',
  'month.2',
  'month.3',
  'month.4',
  'month.5',
  'month.6',
  'month.7',
  'month.8',
  'month.9',
  'month.10',
  'month.11',
];

/** Most frequent value (ties: the first seen); null when there is none. */
function mostFrequent(values: ReadonlyArray<string>): string | null {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: string | null = null;
  let bestCount = 0;
  for (const [v, n] of counts) {
    if (n > bestCount) {
      best = v;
      bestCount = n;
    }
  }
  return best;
}

/** Months since year 0 of a wall time (compares calendar months across years). */
function monthIndex(wallMs: number): number {
  const d = new Date(wallMs);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
}

function monthName(wallMs: number): string {
  return t(MONTH_KEYS[new Date(wallMs).getUTCMonth()] ?? 'month.0');
}

/**
 * Default trip name of the chapters (prd 3.22.7.4).
 *
 * @param startWall local wall time of each chapter start (`chapterStartWallResolver`)
 * @param currentYear the year when the review opens (local)
 */
export function defaultTripName(
  chapters: ReadonlyArray<Chapter>,
  startWall: ChapterStartWall,
  currentYear: number,
): string {
  const countries = chapters.flatMap((c) => c.place?.country ?? []);
  const cities = chapters.flatMap((c) => c.place?.name ?? []);
  const place = mostFrequent(countries) ?? mostFrequent(cities) ?? t('tripName.fallback');
  if (chapters.length === 0) return place;
  const starts = chapters.map(startWall);
  const ends = chapters.map((c, i) => (starts[i] ?? 0) + (c.dateTo - c.dateFrom));
  const first = Math.min(...starts);
  const last = Math.max(...ends);
  if (new Date(last).getUTCFullYear() !== new Date(first).getUTCFullYear())
    return t('tripName.format', {
      place,
      months:
        monthName(first) +
        ' ' +
        new Date(first).getUTCFullYear() +
        ' – ' +
        monthName(last) +
        ' ' +
        new Date(last).getUTCFullYear(),
    });
  const sameMonth = monthIndex(first) === monthIndex(last);
  const months = sameMonth ? monthName(first) : `${monthName(first)}–${monthName(last)}`;
  const year = new Date(first).getUTCFullYear();
  const suffix = year === currentYear ? '' : ` ${String(year)}`;
  return t('tripName.format', { place, months: `${months}${suffix}` });
}

/** The trip name shown and saved (prd 3.22.7.4): the user's name, else the default. */
export function effectiveTripName(overrides: PlanOverrides, defaultName: string): string {
  return overrides.tripName ?? defaultName;
}

/**
 * Overrides with the trip name typed in the save-all dialog (prd 3.22.7.4): trimmed; a blank name
 * or the default one removes the override (the default then follows the plan). Returns `o` itself
 * when nothing changes.
 */
export function withTripName(o: PlanOverrides, typed: string, defaultName: string): PlanOverrides {
  const name = typed.trim();
  const next = name === '' || name === defaultName ? undefined : name;
  if (next === o.tripName) return o;
  const { tripName: _previous, ...rest } = o;
  return next === undefined ? rest : { ...rest, tripName: next };
}
