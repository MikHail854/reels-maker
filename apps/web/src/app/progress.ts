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
