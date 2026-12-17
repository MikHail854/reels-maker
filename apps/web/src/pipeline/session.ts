/**
 * Trip session = everything needed to (re)build the plan without re-analysis (prd 3.9.4): ingest
 * output, analysed items, the geo dataset, settings and overrides. Built by `runTrip`, updated by
 * `rebuild`; the UI (T20) keeps it in its store.
 */
import type { AnalysisRuntime, AnalysisStats, AnalysisTimings } from '@trip-pack/analysis-web';
import { FEATURES } from '../app/features';
import type { MainThreadLoad } from './mainThreadLoad';
import {
  type AppliedPlan,
  type AppError,
  applyOverrides,
  buildPlan,
  type BuildPlanInput,
  type DateRange,
  type ExcludedItem,
  type GeoDataset,
  inDateRange,
  type MediaItem,
  type OffsetResolver,
  type PlanOverrides,
  toLocalWallMs,
  type TripPlan,
  type TripSettings,
} from '@trip-pack/core';
import type { IngestResult, ItemError } from '@trip-pack/media-web';

/** Result of a trip run; immutable — `rebuild` returns a new session. */
export type TripSession = {
  /** Current settings (prd 2.1). */
  readonly settings: TripSettings;
  /** `dateRange` the files were ingested with (prd 3.1.7); bounds what `rebuild` can show. */
  readonly ingestRange: DateRange | null;
  /** Ingest output: files, every ingested item (features null), exclusions, counts (prd 3.1). */
  readonly ingest: IngestResult;
  /** `ingest.items` with features (prd 2.2); same order. */
  readonly items: ReadonlyArray<MediaItem>;
  /** Photos excluded by analysis (`decode_failed`, prd 3.2.4). */
  readonly analysisExcluded: ReadonlyArray<ExcludedItem>;
  /** Reverse-geocoding dataset (prd 3.10); null when it could not be loaded. */
  readonly geo: GeoDataset | null;
  /** Browser UTC offset at an instant (items without `tzOffsetMin`, prd 3.6.1). */
  readonly offsetResolver: OffsetResolver;
  /** Overrides storage key = SHA-256 of the sorted item ids (prd 3.9.2). */
  readonly tripKey: string;
  /** Current user overrides (prd 2.3). */
  readonly overrides: PlanOverrides;
  /** Generated plan (overrides `restored`/suspects applied, carousel edits not). */
  readonly plan: TripPlan;
  /** Effective plan + carousels excluded from export (prd 2.3) — what the UI and export use. */
  readonly applied: AppliedPlan;
  /**
   * Run warnings: `E_TOO_MANY_FILES`, `E_MODEL_LOAD_FAILED` (embedding/faces), `E_STORAGE_QUOTA`
   * (`details.reason`: quota / unavailable / blocked / lost / failed — the UI picks the message).
   */
  readonly warnings: ReadonlyArray<AppError>;
  /** Per-item errors of ingest and analysis; `E_INTERNAL` ones carry `details.errorId`. */
  readonly itemErrors: ReadonlyArray<ItemError>;
  /** Videos kept without a poster (prd 3.2.3) and the reason. */
  readonly posterErrors: ReadonlyArray<ItemError>;
  /** What the analysis did (cache hits, tier-1/tier-2 runs). */
  readonly stats: AnalysisStats;
  /** Initial run only. Task times overlap and include queueing. */
  readonly timings?: {
    readonly totalMs: number;
    readonly hiddenMs?: number;
    readonly prepareMs: number;
    readonly analysisMs: number;
    readonly waitForPlanMs: number;
    readonly planMs: number;
    readonly nearDuplicatesMs?: number;
    readonly tasks: AnalysisTimings;
    readonly pixelCacheHits: number;
    readonly runtime: AnalysisRuntime;
    /** Main-thread long tasks during the analysis stage (prd 3.25.3). */
    readonly mainThread?: MainThreadLoad;
  };
};

/** Inputs of {@link planOf}. */
export type PlanInput = Pick<
  TripSession,
  'settings' | 'ingest' | 'items' | 'analysisExcluded' | 'geo' | 'offsetResolver' | 'overrides'
>;

/**
 * Items the ingest kept that fall outside `range` (prd 3.1.7, by local wall time) → extra
 * `out_of_range` exclusions; lets a narrower date range be applied without re-ingest (prd 3.9.4).
 */
function outOfRange(
  input: PlanInput,
  excludedIds: ReadonlySet<string>,
  range: DateRange | null,
): ExcludedItem[] {
  if (range === null) return [];
  return input.items
    .filter((i) => !excludedIds.has(i.id))
    .filter((i) => !inDateRange(toLocalWallMs(i, input.offsetResolver), range))
    .map((i) => ({ itemId: i.id, reason: 'out_of_range' }));
}

/**
 * The `buildPlan` input of the session data: ingest and analysis exclusions, `out_of_range` items
 * of the current date range, undated items, settings, geo and overrides. Shared by {@link planOf}
 * and the debug report (prd 3.14.2), so the report explains exactly the shown plan.
 */
export function planInputOf(input: PlanInput): BuildPlanInput {
  const known = [...input.ingest.excluded, ...input.analysisExcluded];
  const excludedIds = new Set(known.map((e) => e.itemId));
  const preExcluded = [...known, ...outOfRange(input, excludedIds, input.settings.dateRange)];
  const allExcluded = new Set(preExcluded.map((e) => e.itemId));
  const { carouselSize, look, seed, format } = input.settings;
  return {
    items: input.items,
    preExcluded,
    undated: input.ingest.undated.filter((id) => !allExcluded.has(id)),
    settings: { carouselSize, look, seed, format },
    geo: input.geo,
    fallbackOffsetMin: input.offsetResolver,
    overrides: input.overrides,
  };
}

/**
 * Builds the generated and the effective plan (prd 2.3) from the session data (see
 * {@link planInputOf}). Pure and synchronous (`buildPlan` ≈ 130 ms for 3000 items, prd §5:
 * rebuild ≤ 2 s).
 *
 * @throws AppError `E_INTERNAL` when core produces an invalid plan
 */
export function planOf(
  input: PlanInput,
  duplicatePhase?: (active: boolean) => void,
): { plan: TripPlan; applied: AppliedPlan } {
  const plan = buildPlan(planInputOf(input), duplicatePhase);
  // Auto-enhance parked (FEATURES.autoEnhance): stored enhance overrides are kept but ignored.
  const overrides = FEATURES.autoEnhance
    ? input.overrides
    : { ...input.overrides, enhance: { enabled: false } };
  return { plan, applied: applyOverrides(plan, overrides, input.items) };
}
