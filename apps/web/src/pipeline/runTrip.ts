/**
 * Trip pipeline (prd 3.1–3.9): pick → ingest → analysis (cache first) → plan, with progress,
 * progressive drafts, cancellation and resume from the cache. The UI (T20) owns the store: it
 * passes callbacks and keeps the returned {@link TripSession}.
 *
 * - Resume (prd 3.9.1): features cached by an earlier (even cancelled) run are reused; only new or
 *   changed files are analyzed. Overrides are restored per trip key (prd 3.9.2); a stored object
 *   that no longer parses counts as empty (T18 note).
 * - Progressive plan (planning §2.8): a draft on cache miss and then up to once every
 *   `draftEvery` analyzed items; near-duplicates and quality are recomputed by each build, so the
 *   final plan uses tier-2 quality (T17 note).
 * - Errors (reels-conventions §3, prd §4): per-item problems never abort the run; run-level
 *   unexpected failures surface as `E_INTERNAL` with `details.errorId`, logged once here.
 * - Cancel: `E_CANCELLED` after `analyzeTrip` terminated its workers and closed its bitmaps.
 */
import { analyzeTrip, type AnalyzeTripResult, computeTripKey } from '@trip-pack/analysis-web';
import {
  AppError,
  type AppliedPlan,
  EMPTY_PLAN_OVERRIDES,
  type ExcludedItem,
  type MediaItem,
  parseTripSettings,
  type PlanOverrides,
  type TripPlan,
  type TripSettingsInput,
} from '@trip-pack/core';
import { browserOffsetMin, ingest, type PickedFile } from '@trip-pack/media-web';

import { FEATURES } from '../app/features';
import { DRAFT_STRIP_INTERVAL_MS } from '../app/progress';
import { reportRunError, withItemErrorIds } from './errors';
import { startMainThreadLoad } from './mainThreadLoad';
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
  /** Ingest video files (prd 3.1.2). Default: `FEATURES.video` (off for the photo-only release). */
  readonly acceptVideo?: boolean;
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

async function prepare(options: RunTripOptions) {
  const settings = parseTripSettings(options.settings);
  const dependencies = options.deps ? Promise.resolve(options.deps) : defaultRunTripDeps();
  const geo = dependencies.then((deps) => {
    void deps.persistStorage();
    return deps.loadGeo();
  });
  // Import can fail before preparePlan awaits this background request.
  void geo.catch(() => undefined);
  // Import uses only the time zone, so it can overlap capability probes and ML asset loading.
  const [deps, ingested] = await Promise.all([
    dependencies,
    ingest(options.picked, {
      dateRange: settings.dateRange,
      acceptVideo: options.acceptVideo ?? FEATURES.video,
      offsetResolver: options.deps?.offsetResolver ?? browserOffsetMin,
      ...(options.signal ? { signal: options.signal } : {}),
      onProgress: (p) => options.onProgress?.({ stage: 'ingest', ...p }),
    }),
  ]);
  ingested.warnings.forEach((w) => options.onWarning?.(w));
  return { settings, deps, ingested, geo };
}

type Prepared = Awaited<ReturnType<typeof prepare>>;

async function preparePlan({ settings, deps, ingested, geo }: Prepared) {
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
  return { settings, ingested, tripKey, base };
}

/** Stop waiting for a shared geo download without cancelling it for the next trip. */
async function waitForPlan(ready: ReturnType<typeof preparePlan>, signal?: AbortSignal) {
  if (!signal) return ready;
  const cancelled = () => new AppError('E_CANCELLED', 'Trip cancelled');
  if (signal.aborted) throw cancelled();
  let abort = (): void => {};
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(cancelled());
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([ready, stopped]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function analyze(options: RunTripOptions, prepared: Prepared) {
  const { ingested, deps } = prepared;
  const excluded = new Set(ingested.excluded.map((e) => e.itemId));
  const analysable = ingested.items.filter((i) => !excluded.has(i.id));
  let emitDraft: ReturnType<typeof draftEmitter> | undefined;
  let initial = true;
  let complete = false;
  let nextDraft = 0;
  // The analysis cache and models do not need geocoding or saved carousel edits.
  const ready = preparePlan(prepared).then((value) => {
    emitDraft = draftEmitter(options, value.base, analysable.length);
    if (!initial && !complete && !options.signal?.aborted) emitDraft(ingested.items, []);
    return value;
  });
  // prd 3.25.3: long tasks are counted for the analysis stage only; stopped on every outcome.
  const load = startMainThreadLoad();
  const analysis = analyzeTrip({
    items: analysable,
    files: ingested.files,
    createServices: deps.createServices,
    expected: deps.expected,
    openCache: deps.openCache,
    ...(options.signal ? { signal: options.signal } : {}),
    updateEvery: options.draftEvery ?? DRAFT_EVERY,
    onProgress: (p) => {
      complete = p.done === p.total;
      options.onProgress?.({ stage: 'analysis', ...p });
      // The first progress event includes cache hits. A full hit goes straight to sessionOf.
      if (initial && !complete) emitDraft?.(ingested.items, []);
      initial = false;
    },
    onItems: (partial, excludedSoFar) => {
      if (!emitDraft || complete || !options.onDraft || performance.now() < nextDraft) return;
      emitDraft(mergeFeatures(ingested.items, partial), excludedSoFar);
      // Keep explicit draft cadences for callers outside the processing screen.
      if (options.draftEvery === undefined) nextDraft = performance.now() + DRAFT_STRIP_INTERVAL_MS;
    },
    ...(options.onWarning ? { onWarning: options.onWarning } : {}),
  });
  // Cancellation must not wait for a slow geo request. Observe early plan failures too.
  void ready.catch(() => undefined);
  try {
    const result = await analysis.finally(() => load.stop());
    // stop() is idempotent: the totals were frozen when the analysis settled.
    const mainThread = load.stop();
    const analyzed = performance.now();
    const input = await waitForPlan(ready, options.signal);
    return { analysis: result, input, analyzed, mainThread };
  } finally {
    complete = true;
  }
}

function sessionOf(
  options: RunTripOptions,
  prepared: Awaited<ReturnType<typeof preparePlan>>,
  analysis: AnalyzeTripResult,
  duplicatePhase: (active: boolean) => void,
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
    ...planOf(input, duplicatePhase),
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
  const page = typeof document === 'undefined' ? undefined : document;
  let hiddenSince = page?.hidden ? performance.now() : null;
  let hiddenMs = 0;
  const visibility = () => {
    const now = performance.now();
    if (hiddenSince !== null) hiddenMs += now - hiddenSince;
    hiddenSince = page?.hidden ? now : null;
  };
  page?.addEventListener('visibilitychange', visibility);
  try {
    const start = performance.now();
    const prepared = await prepare(options);
    const imported = performance.now();
    const { analysis, input, analyzed, mainThread } = await analyze(options, prepared);
    const planning = performance.now();
    let nearDuplicatesMs = 0;
    const session = sessionOf(options, input, analysis, (active) => {
      nearDuplicatesMs += performance.now() * (active ? -1 : 1);
    });
    const end = performance.now();
    return {
      ...session,
      timings: {
        totalMs: end - start,
        hiddenMs: Math.min(end - start, hiddenMs + (hiddenSince === null ? 0 : end - hiddenSince)),
        prepareMs: imported - start,
        analysisMs: analyzed - imported,
        waitForPlanMs: planning - analyzed,
        planMs: end - planning,
        nearDuplicatesMs,
        tasks: analysis.timings,
        pixelCacheHits: analysis.pixelCacheHits,
        runtime: analysis.runtime,
        mainThread,
      },
    };
  } catch (error) {
    throw reportRunError(error, 'trip run');
  } finally {
    page?.removeEventListener('visibilitychange', visibility);
  }
}
