import { useEffect, useMemo, useState } from 'react';

import { t, tPlural } from '../app/i18n/ru';
import {
  createEtaTracker,
  DRAFT_STRIP_INTERVAL_MS,
  draftCoverIds,
  type Eta,
  overallPercent,
  stageRows,
  throttleLatest,
} from '../app/progress';
import { appStore, useApp } from '../app/store';
import { ExcludedThumb } from '../components/ExcludedThumb';
import { ProgressStages } from '../components/ProgressStages';
import { Button } from '../components/ui/Button';
import type { TripDraft } from '../pipeline/runTrip';
import { mediaServiceFor } from '../review/mediaService';

/**
 * ETA of the run (prd 3.22.5): progress reports are timed as they reach the store (a subscription,
 * so render stays pure); `unknown` until the rule of {@link createEtaTracker} allows an estimate.
 */
function useEta(now: () => number): Eta {
  const [eta, setEta] = useState<Eta>({ kind: 'unknown' });
  useEffect(() => {
    const tracker = createEtaTracker();
    tracker.observe(appStore.getState().progress, now());
    return appStore.subscribe((state, prev) => {
      if (state.progress === prev.progress) return;
      const next = tracker.observe(state.progress, now());
      setEta((current) => (sameEta(current, next) ? current : next));
    });
  }, [now]);
  return eta;
}

function sameEta(a: Eta, b: Eta): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind !== 'minutes' || b.kind !== 'minutes' || a.minutes === b.minutes;
}

function etaText(eta: Eta): string | null {
  switch (eta.kind) {
    case 'unknown':
      return null;
    case 'lessThanMinute':
      return t('processing.eta.lessThanMinute');
    case 'minutes':
      return tPlural('processing.eta', eta.minutes);
  }
}

/** The store's draft, updated at most every {@link DRAFT_STRIP_INTERVAL_MS} (prd 3.22.5). */
function useThrottledDraft(): TripDraft | null {
  const [draft, setDraft] = useState(() => appStore.getState().draft);
  useEffect(() => {
    const throttle = throttleLatest<TripDraft | null>(setDraft, DRAFT_STRIP_INTERVAL_MS);
    // A draft that arrived between the first render and this effect.
    throttle.push(appStore.getState().draft);
    const unsubscribe = appStore.subscribe((state, prev) => {
      if (state.draft !== prev.draft) throttle.push(state.draft);
    });
    return () => {
      unsubscribe();
      throttle.cancel();
    };
  }, []);
  return draft;
}

/**
 * «Уже нашли хорошие кадры · отсеяно {k}» with the covers of the draft's carousels (prd 3.22.5).
 * Thumbnails go through the review image service of the run's files (tier-1 decode), which the
 * review screen reuses; cancel / reset dispose it (`trackResource`).
 */
function PartialResults({ draft }: { readonly draft: TripDraft }) {
  const track = useApp((s) => s.trackResource);
  const { files } = draft;
  const draftItems = draft.items;
  // `mediaServiceFor` keeps one service per files map (the run's), so a newer draft reuses it;
  // items only provide sizes and kinds.
  const service = useMemo(
    () => mediaServiceFor({ items: draftItems, ingest: { files } }, track),
    [draftItems, files, track],
  );
  const items = useMemo(() => new Map(draftItems.map((i) => [i.id, i])), [draftItems]);
  const covers = draftCoverIds(draft.applied.plan);
  if (covers.length === 0) return null;
  return (
    <section className="flex flex-col gap-3" data-testid="partial-results">
      <p className="text-sm text-soft">
        {t('processing.partial.title', { k: draft.applied.plan.excluded.length })}
      </p>
      <ul className="flex flex-wrap gap-2" data-testid="partial-covers" data-count={covers.length}>
        {covers.map((id, index) => (
          <li key={id} data-item-id={id}>
            <ExcludedThumb
              item={items.get(id)}
              decode
              size="sm"
              service={service}
              label={t('processing.partial.cover', { n: index + 1 })}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Overall bar with percent and ETA (prd 3.22.5). */
function OverallProgress({ percent, eta }: { readonly percent: number; readonly eta: Eta }) {
  const text = etaText(eta);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium tabular-nums" data-testid="processing-percent">
          {t('processing.percent', { n: percent })}
        </span>
        {text !== null && (
          <span className="text-soft" data-testid="processing-eta">
            {text}
          </span>
        )}
      </div>
      <div
        role="progressbar"
        aria-label={t('processing.progress')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={
          text === null
            ? t('processing.percent', { n: percent })
            : `${t('processing.percent', { n: percent })}, ${text}`
        }
        className="h-2 overflow-hidden rounded-full bg-seg"
        data-testid="processing-bar"
      >
        <div
          className="h-full rounded-full bg-primary transition-[width] duration-300"
          style={{ width: `${String(percent)}%` }}
        />
      </div>
    </div>
  );
}

const performanceNow = (): number => performance.now();

/** Props of {@link Processing}; replaced in tests only. */
export type ProcessingProps = {
  /** Clock of the ETA, ms (default `performance.now`). */
  readonly now?: () => number;
};

/** Processing screen (prd 3.22.5; prd §5: live progress and partial results; cancel, prd 3.13). */
export function Processing({ now = performanceNow }: ProcessingProps) {
  const progress = useApp((s) => s.progress);
  const fileCount = useApp((s) => s.picked.length);
  const cancel = useApp((s) => s.cancel);
  const draft = useThrottledDraft();
  const eta = useEta(now);
  const activeLabel = stageRows(progress).find((row) => row.status === 'active')?.label ?? null;
  useEffect(() => {
    // Prefetch the review chunk while the run works: no «Загрузка…» flash at the end, and a
    // missing chunk fails early. The rejection is swallowed — the real lazy load reports it.
    import('./Review').catch(() => undefined);
  }, []);

  return (
    <section
      className="mx-auto flex w-full max-w-[560px] flex-col gap-8 pt-4 sm:pt-10"
      data-testid="screen-processing"
    >
      <div className="flex flex-col gap-2">
        <h1 className="text-[28px] leading-tight font-semibold tracking-[-0.02em]">
          {t('processing.title')}
        </h1>
        <p className="text-soft">{tPlural('processing.intro', fileCount)}</p>
      </div>
      {/* Announces stage changes only; the overall value is exposed by the progressbar. */}
      <p className="sr-only" aria-live="polite" data-testid="processing-announce">
        {activeLabel === null ? '' : t(activeLabel)}
      </p>
      <OverallProgress percent={overallPercent(progress)} eta={eta} />
      <ProgressStages progress={progress} />
      {draft !== null && <PartialResults draft={draft} />}
      <Button onClick={cancel} className="self-start" data-testid="cancel">
        {t('processing.cancel')}
      </Button>
    </section>
  );
}
