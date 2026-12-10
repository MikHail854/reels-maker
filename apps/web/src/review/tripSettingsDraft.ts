/**
 * Draft of the trip settings popover (prd 3.22.6.5): the popover edits a local copy of the
 * settings; nothing reaches the store until «Применить» (or «Подобрать другие кадры»), and
 * closing it (Esc, outside click) drops the copy. Pure helpers, unit-tested in node.
 */
import { CAROUSEL_SIZE_MAX, CAROUSEL_SIZE_MIN, type DateRange, type Look } from '@trip-pack/core';

import { dateRangeFromDays, daysFromDateRange } from '../app/dateRange';
import type { RequestSettings } from '../app/store';
import type { SettingsChange } from '../pipeline/rebuild';

/** Values edited in the popover; dates are `<input type="date">` values (`''` = open end). */
export type TripSettingsDraft = {
  /** prd 3.22.6.5: «до {n}», 3..20. */
  readonly carouselSize: number;
  readonly look: Look;
  readonly fromDay: string;
  readonly toDay: string;
};

/** The settings the popover edits. */
export type DraftSource = Pick<RequestSettings, 'carouselSize' | 'look' | 'dateRange'>;

/** A fresh draft = the current settings (every open of the popover starts from it). */
export function draftOf(settings: DraftSource): TripSettingsDraft {
  const days = daysFromDateRange(settings.dateRange);
  return {
    carouselSize: settings.carouselSize,
    look: settings.look,
    fromDay: days.from,
    toDay: days.to,
  };
}

/** Carousel size kept inside the stepper range 3..20 (prd 3.22.6.5, prd 2.1). */
export function clampCarouselSize(n: number): number {
  return Math.min(CAROUSEL_SIZE_MAX, Math.max(CAROUSEL_SIZE_MIN, Math.round(n)));
}

/** The draft's date range (null = all dates, prd 3.21). */
export function draftRange(draft: TripSettingsDraft): DateRange | null {
  return dateRangeFromDays(draft.fromDay, draft.toDay);
}

function sameRange(a: DateRange | null, b: DateRange | null): boolean {
  if (a === null || b === null) return a === b;
  return a.fromWallMs === b.fromWallMs && a.toWallMs === b.toWallMs;
}

/**
 * The settings change «Применить» sends: only the fields the draft changed, so an untouched date
 * range never triggers a re-ingest check and an empty change means "nothing to rebuild".
 */
export function draftChange(settings: DraftSource, draft: TripSettingsDraft): SettingsChange {
  const range = draftRange(draft);
  return {
    ...(draft.carouselSize === settings.carouselSize ? {} : { carouselSize: draft.carouselSize }),
    ...(draft.look === settings.look ? {} : { look: draft.look }),
    ...(sameRange(range, settings.dateRange) ? {} : { dateRange: range }),
  };
}

/** True when the draft differs from the settings. */
export function isDraftDirty(settings: DraftSource, draft: TripSettingsDraft): boolean {
  return Object.keys(draftChange(settings, draft)).length > 0;
}
