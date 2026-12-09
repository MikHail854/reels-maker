/**
 * Processing-screen stages derived from the pipeline's {@link TripProgress} (prd §5: live
 * progress). `TripProgress` reports ingest (metadata, then hashing for exact duplicates), the
 * analysis (tier 1, junk, tier 2 run inside it, reported as one done/total) and the plan build.
 */
import type { TripPlan } from '@trip-pack/core';

import type { TripProgress } from '../pipeline/runTrip';
import type { MessageKey } from './i18n/ru';

/** Stage ids in pipeline order. */
export const STAGES = ['ingest', 'hash', 'analysis', 'plan'] as const;

/** A processing stage. */
export type StageId = (typeof STAGES)[number];

/** One row of the progress list. */
export type StageRow = {
  readonly id: StageId;
  readonly label: MessageKey;
  readonly status: 'done' | 'active' | 'waiting';
  /** Counts of the active stage when it reports them. */
  readonly done: number | null;
  readonly total: number | null;
  /** Items served from the analysis cache (active analysis only). */
  readonly fromCache: number | null;
};

const LABELS: Readonly<Record<StageId, MessageKey>> = {
  ingest: 'processing.stage.ingest',
  hash: 'processing.stage.hash',
  analysis: 'processing.stage.analysis',
  plan: 'processing.stage.plan',
};

function activeStage(progress: TripProgress | null): StageId {
  if (progress === null) return 'ingest';
  if (progress.stage === 'ingest') return progress.phase === 'hash' ? 'hash' : 'ingest';
  return progress.stage;
}

/** Rows of every stage: earlier ones done, the current one active with its counts. */
export function stageRows(progress: TripProgress | null): StageRow[] {
  const active = STAGES.indexOf(activeStage(progress));
  const counts =
    progress !== null && progress.stage !== 'plan'
      ? { done: progress.done, total: progress.total }
      : { done: null, total: null };
  const fromCache = progress?.stage === 'analysis' ? progress.fromCache : null;
  return STAGES.map((id, index) => {
    if (index < active) {
      return { id, label: LABELS[id], status: 'done', done: null, total: null, fromCache: null };
    }
    if (index > active) {
      return { id, label: LABELS[id], status: 'waiting', done: null, total: null, fromCache: null };
    }
    return { id, label: LABELS[id], status: 'active', ...counts, fromCache };
  });
}

/**
 * Minimum interval between progress store updates (≈ 10/s, prd §5 live progress): the pipeline
 * reports every item, and re-rendering the processing screen per item costs main-thread time
 * during a 3000-file run (T21).
 */
export const PROGRESS_INTERVAL_MS = 100;

/** Coalesces progress reports; see {@link throttleProgress}. */
export type ProgressThrottle = {
  /** Reports a progress value (applied now or at the end of the interval). */
  readonly push: (progress: TripProgress) => void;
  /** Drops a pending value and its timer (run finished, failed or was cancelled). */
  readonly cancel: () => void;
};

/**
 * Throttles progress updates to one per `intervalMs`: the first report and every stage change
 * (ingest metadata → hash → analysis → plan) are applied at once; reports in between are
 * coalesced and the latest one is applied when the interval ends (trailing edge).
 */
export function throttleProgress(
  apply: (progress: TripProgress) => void,
  intervalMs: number = PROGRESS_INTERVAL_MS,
  now: () => number = () => performance.now(),
): ProgressThrottle {
  let lastAt = Number.NEGATIVE_INFINITY;
  let lastStage: StageId | null = null;
  let pending: TripProgress | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const cancel = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    pending = null;
  };
  const emit = (progress: TripProgress): void => {
    cancel();
    lastAt = now();
    lastStage = activeStage(progress);
    apply(progress);
  };
  const push = (progress: TripProgress): void => {
    const elapsed = now() - lastAt;
    if (activeStage(progress) !== lastStage || elapsed >= intervalMs) {
      emit(progress);
      return;
    }
    pending = progress;
    timer ??= setTimeout(() => {
      timer = null;
      if (pending !== null) emit(pending);
    }, intervalMs - elapsed);
  };
  return { push, cancel };
}

/**
 * Share of the overall progress bar per stage, in percent (prd 3.22.5: one bar for the run).
 * Engineering values: the analysis dominates the run time; reading metadata, hashing and the plan
 * build are short. They sum to 100.
 */
export const STAGE_WEIGHTS_PCT: Readonly<Record<StageId, number>> = {
  ingest: 8,
  hash: 2,
  analysis: 85,
  plan: 5,
};

/** Overall progress of the run, integer 0..100 (rounded down; the plan stage counts as begun). */
export function overallPercent(progress: TripProgress | null): number {
  const active = activeStage(progress);
  let pct = 0;
  for (const id of STAGES) {
    if (id === active) break;
    pct += STAGE_WEIGHTS_PCT[id];
  }
  if (progress !== null && progress.stage !== 'plan' && progress.total > 0) {
    pct += (STAGE_WEIGHTS_PCT[active] * Math.min(progress.done, progress.total)) / progress.total;
  }
  return Math.min(100, Math.floor(pct));
}

/** prd 3.22.5: the ETA is shown once the stage is ≥ 5 % done … */
export const ETA_MIN_FRACTION = 0.05;
/** … and has run for ≥ 10 s (prd 3.22.5). */
export const ETA_MIN_ELAPSED_MS = 10_000;

/** Remaining time of the run (prd 3.22.5); `unknown` = not shown. */
export type Eta =
  | { readonly kind: 'unknown' }
  | { readonly kind: 'lessThanMinute' }
  | { readonly kind: 'minutes'; readonly minutes: number };

const UNKNOWN_ETA: Eta = { kind: 'unknown' };

/**
 * ETA rule (prd 3.22.5) from the average rate of the current stage: `done` of `total` items after
 * `elapsedMs` in the stage. Unknown below 5 % or 10 s (or without progress); under 60 s →
 * «Меньше минуты»; else whole minutes, rounded to the nearest (≥ 1).
 */
export function estimateEta(done: number, total: number, elapsedMs: number): Eta {
  if (total <= 0 || done <= 0 || elapsedMs <= 0) return UNKNOWN_ETA;
  if (done / total < ETA_MIN_FRACTION || elapsedMs < ETA_MIN_ELAPSED_MS) return UNKNOWN_ETA;
  const remainingSec = ((Math.max(0, total - done) / done) * elapsedMs) / 1000;
  if (remainingSec < 60) return { kind: 'lessThanMinute' };
  return { kind: 'minutes', minutes: Math.max(1, Math.round(remainingSec / 60)) };
}

/** Feeds progress reports with their time; answers the current {@link Eta}. */
export type EtaTracker = {
  readonly observe: (progress: TripProgress | null, nowMs: number) => Eta;
};

/**
 * Tracks when the current stage started and estimates the ETA with {@link estimateEta}. Only the
 * analysis stage has a known remainder: before it the analysis time is unknown (ETA hidden), after
 * it the plan build reports no counts (hidden). The stage clock starts at its first report.
 */
export function createEtaTracker(): EtaTracker {
  let stage: StageId | null = null;
  let startMs = 0;
  return {
    observe(progress, nowMs) {
      const current = progress === null ? null : activeStage(progress);
      if (current !== stage) {
        stage = current;
        startMs = nowMs;
      }
      if (progress?.stage !== 'analysis') return UNKNOWN_ETA;
      return estimateEta(progress.done, progress.total, nowMs - startMs);
    },
  };
}

/** Throttle of the latest value; see {@link throttleLatest}. */
export type LatestThrottle<T> = {
  readonly push: (value: T) => void;
  /** Drops a pending value and its timer. */
  readonly cancel: () => void;
};

/**
 * Applies at most one value per `intervalMs` (leading + trailing edge, latest value wins). The
 * creation counts as an application: the caller already shows the current value.
 */
export function throttleLatest<T>(
  apply: (value: T) => void,
  intervalMs: number,
  now: () => number = () => performance.now(),
): LatestThrottle<T> {
  let lastAt = now();
  let pending: { readonly value: T } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    pending = null;
  };
  const emit = (value: T): void => {
    cancel();
    lastAt = now();
    apply(value);
  };
  const push = (value: T): void => {
    const elapsed = now() - lastAt;
    if (elapsed >= intervalMs) {
      emit(value);
      return;
    }
    pending = { value };
    timer ??= setTimeout(() => {
      timer = null;
      if (pending !== null) emit(pending.value);
    }, intervalMs - elapsed);
  };
  return { push, cancel };
}

/** prd 3.22.5: the partial-results strip is updated at most every 2 s. */
export const DRAFT_STRIP_INTERVAL_MS = 2000;

/** prd 3.22.5: up to 9 thumbnails in the partial-results strip. */
export const DRAFT_STRIP_MAX = 9;

/** Cover ids of the draft plan's chapter carousels, in plan order, at most {@link DRAFT_STRIP_MAX}. */
export function draftCoverIds(plan: TripPlan): string[] {
  return plan.chapters
    .flatMap((c) => (c.carousel === null ? [] : [c.carousel.coverId]))
    .slice(0, DRAFT_STRIP_MAX);
}
