import { useEffect } from 'react';

import { t } from '../app/i18n/ru';
import { stageRows } from '../app/progress';
import { useApp } from '../app/store';
import { ProgressStages } from '../components/ProgressStages';
import type { TripDraft } from '../pipeline/runTrip';

function PartialResults({ draft }: { readonly draft: TripDraft }) {
  return (
    <ul className="flex flex-col gap-1 text-sm text-neutral-700" data-testid="partial-results">
      <li data-testid="partial-chapters" data-count={draft.plan.chapters.length}>
        {t('processing.partial.chapters', { n: draft.plan.chapters.length })}
      </li>
      <li>{t('processing.partial.analyzed', { done: draft.analyzed, total: draft.total })}</li>
      <li>{t('processing.partial.excluded', { n: draft.plan.excluded.length })}</li>
    </ul>
  );
}

/** Processing screen (prd §5: live progress and partial results; cancel, prd 3.13). */
export function Processing() {
  const progress = useApp((s) => s.progress);
  const draft = useApp((s) => s.draft);
  const cancel = useApp((s) => s.cancel);
  const activeLabel = stageRows(progress).find((row) => row.status === 'active')?.label ?? null;
  useEffect(() => {
    // Prefetch the review chunk while the run works: no «Загрузка…» flash at the end, and a
    // missing chunk fails early. The rejection is swallowed — the real lazy load reports it.
    import('./Review').catch(() => undefined);
  }, []);

  return (
    <section className="flex flex-col gap-6" data-testid="screen-processing" aria-busy="true">
      <h1 className="text-2xl font-semibold">{t('processing.title')}</h1>
      {/* Announces stage changes only; per-item counts are exposed by the <progress> element. */}
      <p className="sr-only" aria-live="polite" data-testid="processing-announce">
        {activeLabel === null ? '' : t(activeLabel)}
      </p>
      <ProgressStages progress={progress} />
      {draft !== null && <PartialResults draft={draft} />}
      <p className="text-xs text-neutral-500">{t('processing.keepOpen')}</p>
      <button
        type="button"
        onClick={cancel}
        className="self-start rounded-md border border-neutral-900 px-4 py-2 text-sm font-medium hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
        data-testid="cancel"
      >
        {t('processing.cancel')}
      </button>
    </section>
  );
}
