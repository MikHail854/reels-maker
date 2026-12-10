/**
 * Plan rebuilds without re-analysis (prd 3.9.4, prd §5: ≤ 2 s): settings changes (`carouselSize`,
 * `look`, `format` (prd 3.22.3), `dateRange`, `seed` — «Подобрать другие кадры» = new seed, overrides kept,
 * prd 3.22.6.5) and
 * override edits re-run only the pure core plan build on the session's features.
 *
 * A date range that reaches beyond the range the files were ingested with needs items that were
 * never analyzed (or exact-duplicate checked): {@link rebuild} then answers `reingest`, and the
 * caller runs `runTrip` again with the same files — the cache makes that an analysis of the new
 * items only (prd 3.9.1).
 */
import {
  type AppError,
  type DateRange,
  parsePlanOverrides,
  parseTripSettings,
  type PlanOverrides,
  SEED_MAX,
  type TripSettings,
  type TripSettingsInput,
} from '@trip-pack/core';

import { reportRunError } from './errors';
import type { RunTripDeps } from './services';
import { planOf, type TripSession } from './session';

/** Settings a rebuild may change (prd 3.9.4; `format`: prd 3.22.3, rebuilt at once). */
export type SettingsChange = Partial<
  Pick<TripSettingsInput, 'carouselSize' | 'look' | 'format' | 'dateRange' | 'seed'>
>;

/** Outcome of {@link rebuild}. */
export type RebuildResult =
  | { readonly kind: 'rebuilt'; readonly session: TripSession }
  /** The new date range needs files outside the ingested range: run `runTrip` with `settings`. */
  | { readonly kind: 'reingest'; readonly settings: TripSettings }
  /** The change is invalid (e.g. `from` after `to`); nothing changed, nothing logged. */
  | { readonly kind: 'invalid'; readonly reason: string };

function sameRange(a: DateRange | null, b: DateRange | null): boolean {
  if (a === null || b === null) return a === b;
  return a.fromWallMs === b.fromWallMs && a.toWallMs === b.toWallMs;
}

/**
 * True when `next` may include items the ingest did not keep: wall times outside the `ingested`
 * range (prd 3.1.7), or any other range when the ingest dropped files over the limit (prd 3.1.3:
 * the limit applies last, after the `dateRange` exclusions)
 * — the kept set was chosen for the ingested range.
 */
export function needsReingest(
  ingested: DateRange | null,
  next: DateRange | null,
  droppedOverLimit = 0,
): boolean {
  if (droppedOverLimit > 0 && !sameRange(ingested, next)) return true;
  if (ingested === null) return false;
  if (next === null) return true;
  return next.fromWallMs < ingested.fromWallMs || next.toWallMs > ingested.toWallMs;
}

/** A random uint32 seed for «Подобрать другие кадры» (prd 2.1, 3.22.6.5). */
export function randomSeed(): number {
  const [value = 0] = crypto.getRandomValues(new Uint32Array(1));
  return Math.min(value, SEED_MAX);
}

function replanned(session: TripSession, settings: TripSettings, overrides: PlanOverrides) {
  try {
    return { ...session, settings, overrides, ...planOf({ ...session, settings, overrides }) };
  } catch (error) {
    throw reportRunError(error, 'plan rebuild');
  }
}

/**
 * Rebuilds the plan after a settings change from the session's features (prd 3.9.4); overrides
 * are kept (prd 3.11.4). Synchronous, no analysis, no I/O.
 *
 * Invalid settings (user input, e.g. `from` after `to`) answer `invalid` and are not logged.
 *
 * @throws AppError `E_INTERNAL` (plan build failure; with `details.errorId`, logged once)
 */
export function rebuild(session: TripSession, change: SettingsChange): RebuildResult {
  let settings: TripSettings;
  try {
    settings = parseTripSettings({ ...session.settings, ...change });
  } catch (error) {
    return { kind: 'invalid', reason: error instanceof Error ? error.message : String(error) };
  }
  const dropped = session.ingest.droppedOverLimitCount;
  if (needsReingest(session.ingestRange, settings.dateRange, dropped)) {
    return { kind: 'reingest', settings };
  }
  return { kind: 'rebuilt', session: replanned(session, settings, session.overrides) };
}

/**
 * Applies new user overrides (prd 2.3) and rebuilds the plan; nothing is persisted (see
 * {@link saveOverrides}).
 *
 * @throws AppError `E_INTERNAL` (invalid overrides or plan; with `details.errorId`, logged once)
 */
export function withOverrides(session: TripSession, overrides: PlanOverrides): TripSession {
  let parsed: PlanOverrides;
  try {
    parsed = parsePlanOverrides(overrides);
  } catch (error) {
    throw reportRunError(error, 'overrides');
  }
  return replanned(session, session.settings, parsed);
}

/**
 * Stores the session's overrides under its trip key (prd 3.9.2). Storage problems degrade
 * silently to "not stored" (the cache reports `E_STORAGE_QUOTA` through `onWarning`).
 */
export async function saveOverrides(
  session: TripSession,
  options: {
    readonly deps?: RunTripDeps;
    readonly onWarning?: (warning: AppError) => void;
  } = {},
): Promise<void> {
  // Lazy: the services module pulls the analysis stack (T21: main bundle size).
  const { defaultRunTripDeps, OVERRIDES_CACHE_TAG } = await import('./services');
  const deps = options.deps ?? (await defaultRunTripDeps());
  const cache = await deps.openCache(OVERRIDES_CACHE_TAG, options.onWarning ?? (() => undefined));
  try {
    await cache.putOverrides(session.tripKey, session.overrides);
  } finally {
    cache.close();
  }
}
