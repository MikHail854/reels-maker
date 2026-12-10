/**
 * Caption slot values (prd 3.22.8.3): `{place}`, `{time}`, `{dayPart}`, `{date}`, `{days}`.
 * All times are local wall times (see `toLocalWallMs`); no `Intl`, fixed Russian tables.
 */
import { RU_MONTHS_GENITIVE } from '../chapters/naming';

/** Template slots (prd 3.22.8.3), written as `{name}` in a template text. */
export const CAPTION_SLOT_NAMES = ['place', 'time', 'dayPart', 'date', 'days'] as const;
/** One template slot. */
export type CaptionSlot = (typeof CAPTION_SLOT_NAMES)[number];

/** Day parts a template can be tagged with (prd 3.22.8.3). */
export const CAPTION_DAY_PARTS = ['morning', 'day', 'evening', 'night'] as const;
/** One day part tag. */
export type CaptionDayPart = (typeof CAPTION_DAY_PARTS)[number];

/** `{dayPart}` slot values (prd 3.22.8.3). */
const DAY_PART_RU: Readonly<Record<CaptionDayPart, string>> = {
  morning: 'утро',
  day: 'день',
  evening: 'вечер',
  night: 'ночь',
};

/** `{time}` suffix per day part (prd 3.22.8.3). */
const TIME_SUFFIX_RU: Readonly<Record<CaptionDayPart, string>> = {
  morning: 'утра',
  day: 'дня',
  evening: 'вечера',
  night: 'ночи',
};

/** Local wall-clock hour (0–23) of a wall time. */
export function wallHour(wallMs: number): number {
  return new Date(wallMs).getUTCHours();
}

/**
 * Day part of a local hour (prd 3.22.8.3): morning 5–11, day 12–16, evening 17–22, night 23–4.
 */
export function captionDayPart(hour: number): CaptionDayPart {
  if (hour >= 5 && hour <= 11) return 'morning';
  if (hour >= 12 && hour <= 16) return 'day';
  if (hour >= 17 && hour <= 22) return 'evening';
  return 'night';
}

/** `{dayPart}` value of a local hour: «утро» / «день» / «вечер» / «ночь» (prd 3.22.8.3). */
export function formatDayPart(hour: number): string {
  return DAY_PART_RU[captionDayPart(hour)];
}

/**
 * `{time}` value of a local hour (prd 3.22.8.3), 12-hour form with the day-part suffix:
 * 6 → «6 утра», 12 → «12 дня», 13 → «1 дня», 19 → «7 вечера», 0 → «12 ночи», 3 → «3 ночи».
 */
export function formatCaptionTime(hour: number): string {
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12} ${TIME_SUFFIX_RU[captionDayPart(hour)]}`;
}

/** `{date}` value: day and genitive month of a local wall time, «14 мая» (prd 3.22.8.3). */
export function formatCaptionDate(wallMs: number): string {
  const date = new Date(wallMs);
  return `${date.getUTCDate()} ${RU_MONTHS_GENITIVE[date.getUTCMonth()] ?? ''}`;
}

/** Russian plural form of «день» for a count: 1 день, 2 дня, 5 дней, 11 дней, 21 день, 22 дня. */
function daysWord(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'день';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'дня';
  return 'дней';
}

/** `{days}` value: a day count with the correct plural, «5 дней» (prd 3.22.8.3). */
export function formatCaptionDays(days: number): string {
  return `${days} ${daysWord(days)}`;
}

/** Fills `{slot}` placeholders; `null` when a used slot has no value (unknown slots included). */
export function fillSlots(
  text: string,
  values: Readonly<Partial<Record<CaptionSlot, string>>>,
): string | null {
  let missing = false;
  const filled = text.replace(/\{([^{}]*)\}/g, (_, name: string) => {
    const value = Object.hasOwn(values, name)
      ? (values as Readonly<Record<string, string | undefined>>)[name]
      : undefined;
    if (value === undefined) missing = true;
    return value ?? '';
  });
  return missing ? null : filled;
}
