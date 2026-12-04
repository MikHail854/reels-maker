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
  seed: seedSchema,
});

/** Validated trip settings with defaults applied (prd 2.1). */
export type TripSettings = DeepReadonly<z.output<typeof tripSettingsSchema>>;

/** Settings as accepted from callers (optional fields get PRD defaults). */
export type TripSettingsInput = z.input<typeof tripSettingsSchema>;

/**
 * Validates settings and applies PRD defaults (carouselSize 10, look natural, all dates).
 *
 * @throws AppError `E_INTERNAL` with the zod error as `cause` when the settings are invalid
 */
export function parseTripSettings(value: unknown): TripSettings {
  return parseWith(tripSettingsSchema, value, 'TripSettings');
}
