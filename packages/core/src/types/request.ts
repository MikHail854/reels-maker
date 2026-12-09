import { z } from 'zod';

import {
  CAROUSEL_SIZE_DEFAULT,
  CAROUSEL_SIZE_MAX,
  CAROUSEL_SIZE_MIN,
  SEED_MAX,
} from '../constants';
import { parseWith } from './parse';
import type { DeepReadonly } from './readonly';

/** Color looks for the whole trip (prd 2.1, prd 3.8.7). */
export const LOOKS = ['natural', 'warm', 'cinematic', 'film'] as const;

/** Color look id (prd 2.1). */
export type Look = (typeof LOOKS)[number];

/** Zod schema of a color look. */
export const lookSchema = z.enum(LOOKS);

/**
 * Slide formats (prd 3.22.3, replaces the fixed 4:5 of prd 3.8.1 / 2.4): fixed aspects `4:5`,
 * `3:4`, `1:1`, or `original` (every slide is the full frame at the photo's own aspect).
 */
export const SLIDE_FORMATS = ['4:5', '3:4', '1:1', 'original'] as const;

/** Slide format id (prd 3.22.3). */
export type SlideFormat = (typeof SLIDE_FORMATS)[number];

/** Zod schema of a slide format (prd 3.22.3). */
export const slideFormatSchema = z.enum(SLIDE_FORMATS);

/** Default slide format (prd 3.22.3). */
export const SLIDE_FORMAT_DEFAULT: SlideFormat = '4:5'; // prd 3.22.3

/** Output aspect `w/h` of the fixed formats (prd 3.22.3). */
const FORMAT_ASPECTS: Readonly<Record<Exclude<SlideFormat, 'original'>, number>> = {
  '4:5': 4 / 5, // prd 3.22.3
  '3:4': 3 / 4, // prd 3.22.3
  '1:1': 1, // prd 3.22.3
};

/**
 * Slide aspect `w/h` of a format (prd 3.22.3): 4:5 → 0.8, 3:4 → 0.75, 1:1 → 1; `null` for
 * `original` (each slide keeps its photo's own aspect).
 */
export function formatAspect(format: SlideFormat): number | null {
  return format === 'original' ? null : FORMAT_ASPECTS[format];
}

/** uint32 seed (prd 2.1). */
export const seedSchema = z.number().int().min(0).max(SEED_MAX);

/** Carousel size: int 3..20 (prd 2.1). */
export const carouselSizeSchema = z.number().int().min(CAROUSEL_SIZE_MIN).max(CAROUSEL_SIZE_MAX);

/**
 * Capture date filter (prd 2.1, prd 3.1.7), both ends inclusive.
 *
 * Values are **local wall-time milliseconds**, not UTC instants: the wall clock of the capture
 * place written as if it were UTC, i.e. `Date.UTC(year, month, day, hh, mm, ss)`. Prd 3.1.7
 * filters by the local wall time of capture, so a photo taken at 23:30 in Tokyo belongs to that
 * Tokyo day whatever the browser time zone is. The UI converts a picked day range to
 * `{ fromWallMs: Date.UTC(y1, m1, d1), toWallMs: Date.UTC(y2, m2, d2 + 1) - 1 }`.
 */
export const dateRangeSchema = z
  .object({
    fromWallMs: z.number().int(),
    toWallMs: z.number().int(),
  })
  .refine((r) => r.fromWallMs <= r.toWallMs, {
    message: 'dateRange.fromWallMs must be <= toWallMs',
    path: ['toWallMs'],
  });

/** Inclusive capture date filter in local wall-time ms, see {@link dateRangeSchema}. */
export type DateRange = DeepReadonly<z.infer<typeof dateRangeSchema>>;

/**
 * Trip settings = `TripRequest` without `files` (prd 2.1). Files never reach core.
 * `seed` is required: core is deterministic, the random seed is chosen by the caller.
 * `dateRange: null` means "all dates".
 */
export const tripSettingsSchema = z.object({
  dateRange: dateRangeSchema.nullable().default(null),
  carouselSize: carouselSizeSchema.default(CAROUSEL_SIZE_DEFAULT),
  look: lookSchema.default('natural'),
  format: slideFormatSchema.default(SLIDE_FORMAT_DEFAULT), // prd 3.22.3
  seed: seedSchema,
});

/** Validated trip settings with defaults applied (prd 2.1). */
export type TripSettings = DeepReadonly<z.output<typeof tripSettingsSchema>>;

/** Settings as accepted from callers (optional fields get PRD defaults). */
export type TripSettingsInput = z.input<typeof tripSettingsSchema>;

/**
 * Validates settings and applies PRD defaults (carouselSize 10, look natural, all dates,
 * format 4:5).
 *
 * @throws AppError `E_INTERNAL` with the zod error as `cause` when the settings are invalid
 */
export function parseTripSettings(value: unknown): TripSettings {
  return parseWith(tripSettingsSchema, value, 'TripSettings');
}
