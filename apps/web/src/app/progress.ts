/**
 * Processing-screen stages derived from the pipeline's {@link TripProgress} (prd §5: live
 * progress). `TripProgress` reports ingest (metadata, then hashing for exact duplicates), the
 * analysis (tier 1, junk, tier 2 run inside it, reported as one done/total) and the plan build.
 */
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
