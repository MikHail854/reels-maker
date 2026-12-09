/**
 * Trip pipeline (prd 3.1–3.9): pick → ingest → analysis (cache first) → plan, with progress,
 * progressive drafts, cancellation and resume from the cache. The UI (T20) owns the store: it
 * passes callbacks and keeps the returned {@link TripSession}.
 *
 * - Resume (prd 3.9.1): features cached by an earlier (even cancelled) run are reused; only new or
 *   changed files are analyzed. Overrides are restored per trip key (prd 3.9.2); a stored object
 *   that no longer parses counts as empty (T18 note).
 * - Progressive plan (planning §2.8): a draft after ingest (no features yet) and then every
 *   `draftEvery` analyzed items; near-duplicates and quality are recomputed by each build, so the
 *   final plan uses tier-2 quality (T17 note).
 * - Errors (reels-conventions §3, prd §4): per-item problems never abort the run; run-level
 *   unexpected failures surface as `E_INTERNAL` with `details.errorId`, logged once here.
 * - Cancel: `E_CANCELLED` after `analyzeTrip` terminated its workers and closed its bitmaps.
 */
import { analyzeTrip, type AnalyzeTripResult, computeTripKey } from '@trip-pack/analysis-web';
import {
  type AppError,
  type AppliedPlan,
  EMPTY_PLAN_OVERRIDES,
  type ExcludedItem,
  type MediaItem,
  parseTripSettings,
  type PlanOverrides,
  type TripPlan,
  type TripSettings,
  type TripSettingsInput,
} from '@trip-pack/core';
import { ingest, type IngestResult, type PickedFile } from '@trip-pack/media-web';

import { reportRunError, withItemErrorIds } from './errors';
import { defaultRunTripDeps, OVERRIDES_CACHE_TAG, type RunTripDeps } from './services';
import { type PlanInput, planOf, type TripSession } from './session';

/** Drafts are rebuilt after this many analyzed items (≈ 130 ms per build of 3000 items). */
export const DRAFT_EVERY = 200;

/** Pipeline progress for the processing screen (prd §5: live progress). */
export type TripProgress =
  | {
      readonly stage: 'ingest';
      readonly phase: 'metadata' | 'hash';
      readonly done: number;
      readonly total: number;
    }
  | {
      readonly stage: 'analysis';
      readonly done: number;
      readonly total: number;
      readonly fromCache: number;
    }
  | { readonly stage: 'plan' };

/** A partial plan while the analysis runs (prd §5: partial results). */
export type TripDraft = {
  readonly plan: TripPlan;
  readonly applied: AppliedPlan;
  /** Items with features so far / analysable items. */
  readonly analyzed: number;
  readonly total: number;
  /** Ingested items (features so far) and their original files: thumbnails of the draft (prd 3.22.5). */
  readonly items: ReadonlyArray<MediaItem>;
  readonly files: ReadonlyMap<string, File>;
};

/** Options of {@link runTrip}. */
export type RunTripOptions = {
  readonly picked: ReadonlyArray<PickedFile>;
  /** Settings (prd 2.1); `seed` is required (the UI draws a random one). */
  readonly settings: TripSettingsInput;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: TripProgress) => void;
  readonly onDraft?: (draft: TripDraft) => void;
  /** Warnings as they happen (`E_TOO_MANY_FILES`, `E_MODEL_LOAD_FAILED`, `E_STORAGE_QUOTA`). */
  readonly onWarning?: (warning: AppError) => void;
  readonly draftEvery?: number;
  /** Default: {@link defaultRunTripDeps}. */
  readonly deps?: RunTripDeps;
};

/** Stored overrides of the trip, or empty (absent / invalid / cache unavailable). */
async function loadOverrides(deps: RunTripDeps, tripKey: string): Promise<PlanOverrides> {
  const cache = await deps.openCache(OVERRIDES_CACHE_TAG, () => undefined);
  try {
    return (await cache.getOverrides(tripKey)) ?? EMPTY_PLAN_OVERRIDES;
  } finally {
    cache.close();
  }
}

/** `items` with the features of `analyzed` (by id); order kept. */
function mergeFeatures(
  items: ReadonlyArray<MediaItem>,
  analyzed: ReadonlyArray<MediaItem>,
): MediaItem[] {
  const byId = new Map(analyzed.map((i) => [i.id, i]));
  return items.map((i) => byId.get(i.id) ?? i);
}

/** Emits drafts; a failing draft build is reported once and drafts stop (the run continues). */
function draftEmitter(
  options: RunTripOptions,
  base: Omit<PlanInput, 'items' | 'analysisExcluded'>,
  total: number,
) {
  let broken = false;
  return (items: ReadonlyArray<MediaItem>, analysisExcluded: ReadonlyArray<ExcludedItem>): void => {
    if (broken || options.onDraft === undefined) return;
    try {
      const { plan, applied } = planOf({ ...base, items, analysisExcluded });
      const analyzed = items.filter((i) => i.features !== null).length;
      options.onDraft({ plan, applied, analyzed, total, items, files: base.ingest.files });
    } catch (error) {
      broken = true;
      reportRunError(error, 'draft plan');
    }
  };
}

type Prepared = {
  readonly settings: TripSettings;
  readonly deps: RunTripDeps;
  readonly ingested: IngestResult;
  readonly tripKey: string;
  readonly overrides: PlanOverrides;
};

async function prepare(options: RunTripOptions): Promise<Prepared & { base: PlanInput }> {
  const settings = parseTripSettings(options.settings);
  const deps = options.deps ?? (await defaultRunTripDeps());
  void deps.persistStorage();
  const geo = deps.loadGeo();
  const ingested = await ingest(options.picked, {
    dateRange: settings.dateRange,
    offsetResolver: deps.offsetResolver,
    ...(options.signal ? { signal: options.signal } : {}),
    onProgress: (p) => options.onProgress?.({ stage: 'ingest', ...p }),
  });
  ingested.warnings.forEach((w) => options.onWarning?.(w));
  const tripKey = await computeTripKey(ingested.items.map((i) => i.id));
  const overrides = await loadOverrides(deps, tripKey);
  const base: PlanInput = {
    settings,
    ingest: ingested,
    items: ingested.items,
    analysisExcluded: [],
    geo: await geo,
    offsetResolver: deps.offsetResolver,
    overrides,
  };
  return { settings, deps, ingested, tripKey, overrides, base };
}

function analyze(options: RunTripOptions, prepared: Prepared & { base: PlanInput }) {
  const { ingested, deps, base } = prepared;
  const excluded = new Set(ingested.excluded.map((e) => e.itemId));
  const analysable = ingested.items.filter((i) => !excluded.has(i.id));
  const emitDraft = draftEmitter(options, base, analysable.length);
  emitDraft(ingested.items, []); // chapters by time/GPS before any feature (planning §2.8)
  return analyzeTrip({
    items: analysable,
    files: ingested.files,
    createServices: deps.createServices,
    expected: deps.expected,
    openCache: deps.openCache,
    ...(options.signal ? { signal: options.signal } : {}),
    updateEvery: options.draftEvery ?? DRAFT_EVERY,
    onProgress: (p) => options.onProgress?.({ stage: 'analysis', ...p }),
    onItems: (partial, excludedSoFar) =>
      emitDraft(mergeFeatures(ingested.items, partial), excludedSoFar),
    ...(options.onWarning ? { onWarning: options.onWarning } : {}),
  });
}

function sessionOf(
  options: RunTripOptions,
  prepared: Prepared & { base: PlanInput },
  analysis: AnalyzeTripResult,
): TripSession {
  options.onProgress?.({ stage: 'plan' });
  const { ingested } = prepared;
  const input: PlanInput = {
    ...prepared.base,
    items: mergeFeatures(ingested.items, analysis.items),
    analysisExcluded: analysis.excluded,
  };
  return {
    ...input,
    ...planOf(input),
    ingestRange: prepared.settings.dateRange,
    tripKey: prepared.tripKey,
    warnings: [...ingested.warnings, ...analysis.warnings],
    itemErrors: [
      ...withItemErrorIds(ingested.itemErrors, true), // ingest already logged them (T5)
      ...withItemErrorIds(analysis.itemErrors, false),
    ],
    posterErrors: withItemErrorIds(analysis.posterErrors, false),
    stats: analysis.stats,
  };
}

/**
 * Runs the whole pipeline on picked files (prd 3.1–3.9) and returns the trip session.
 *
 * @throws AppError `E_NO_VALID_MEDIA` (nothing left after ingest), `E_CANCELLED`,
 *   `E_OUT_OF_MEMORY`, `E_INTERNAL` (with `details.errorId`, logged once)
 */
export async function runTrip(options: RunTripOptions): Promise<TripSession> {
  try {
    const prepared = await prepare(options);
    const analysis = await analyze(options, prepared);
    return sessionOf(options, prepared, analysis);
  } catch (error) {
    throw reportRunError(error, 'trip run');
  }
}
