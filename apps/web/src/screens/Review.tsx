import { type MediaItem, SUMMARY_KEY, type TripPlan } from '@trip-pack/core';
import { useCallback, useMemo, useState } from 'react';

import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { AlternatesDrawer } from '../components/AlternatesDrawer';
import { type CardModel, ChapterCard } from '../components/ChapterCard';
import { PhotoViewer, type ViewerAction } from '../components/PhotoViewer';
import { TripSettingsForm } from '../components/TripSettingsForm';
import type { TripSession } from '../pipeline/session';
import {
  chapterDates,
  chapterSuspects,
  excludedCounts,
  nearDuplicateIds,
  visibleUndated,
} from '../review/chapterInfo';
import {
  type CarouselKey,
  clearSuspect,
  confirmSuspects,
  removeSlide,
  replaceSlide,
  setCover,
  setSlideMode,
} from '../review/edits';
import { editableOf, listOf, type ViewerSource } from '../review/viewerSource';
import { DEBUG_MODE, debugReport, downloadDebugReport } from '../debug/debugMode';
import { NAV_BUTTON } from './navButton';

type Drawer = { readonly key: CarouselKey; readonly from: string };
type Viewer = { readonly source: ViewerSource; readonly index: number };

/** Card models: the summary first (when present), then chapters (prd 3.11.1). */
function cardModels(
  plan: TripPlan,
  session: TripSession,
  items: ReadonlyMap<string, MediaItem>,
  skip: ReadonlySet<string>,
): CardModel[] {
  const excluded = excludedCounts(plan, items);
  const summary: CardModel[] =
    plan.summary === null
      ? []
      : [
          {
            key: SUMMARY_KEY,
            isSummary: true,
            title: plan.summary.title,
            dates: null,
            counts: null,
            carousel: plan.summary.carousel,
            excludedFromExport: skip.has(SUMMARY_KEY),
            photoIds: [],
            suspects: [],
          },
        ];
  const chapters = plan.chapters.map((c): CardModel => ({
    key: c.id,
    isSummary: false,
    title: c.title,
    dates: chapterDates(c, items, session.offsetResolver),
    counts: {
      photos: c.itemIds.length,
      videos: c.videoIds.length,
      excluded: excluded.get(c.id) ?? 0,
    },
    carousel: c.carousel,
    excludedFromExport: skip.has(c.id),
    photoIds: c.itemIds,
    suspects: chapterSuspects(c, plan),
  }));
  return [...summary, ...chapters];
}

/**
 * Review screen (prd 3.11): the "Итоги поездки" card and the chapters with their carousel editors,
 * suspects and photos; global settings + «Пересобрать» (prd 3.11.4); the full-screen preview
 * (prd 3.11.5) and the alternates drawer; skipped-files / undated notes; links to Excluded and
 * Export.
 */
export function Review() {
  const plan = useApp((s) => s.plan);
  const session = useApp((s) => s.session);
  const skipCarousels = useApp((s) => s.applied?.skipCarousels);
  const setOverrides = useApp((s) => s.setOverrides);
  const rebuildNewSeed = useApp((s) => s.rebuildNewSeed);
  const go = useApp((s) => s.go);
  const reset = useApp((s) => s.reset);
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  /**
   * Drawer change applied after the viewer has closed (so focus moves from the viewer to the next
   * dialog): open it for a slide, or close it after a choice.
   */
  const [afterViewer, setAfterViewer] = useState<{ readonly drawer: Drawer | null } | null>(null);

  const items = useMemo(
    () => new Map((session?.items ?? []).map((i) => [i.id, i])),
    [session?.items],
  );
  const cards = useMemo(
    () =>
      plan === null || session === null
        ? []
        : cardModels(plan, session, items, new Set(skipCarousels ?? [])),
    [plan, session, items, skipCarousels],
  );
  const nearDups = useMemo(
    () => (plan === null ? new Set<string>() : nearDuplicateIds(plan)),
    [plan],
  );

  const closeViewer = useCallback(() => {
    setViewer(null);
    if (afterViewer !== null) setDrawer(afterViewer.drawer);
    setAfterViewer(null);
  }, [afterViewer]);

  if (plan === null || session === null) return null;

  const orderOf = (key: CarouselKey): string[] =>
    editableOf(plan, key)?.carousel?.slides.map((s) => s.itemId) ?? [];

  const choose = (key: CarouselKey, from: string, to: string): void => {
    const order = orderOf(key);
    setOverrides((o) => replaceSlide(o, key, order, from, to, nearDups.has(to)));
  };

  const suspectActions = (id: string): ViewerAction[] => [
    {
      id: 'suspect-confirm',
      label: t('review.suspects.confirm'),
      onSelect: () => {
        setOverrides((o) => confirmSuspects(o, [id]));
      },
    },
    {
      id: 'suspect-keep',
      label: t('review.suspects.keep'),
      onSelect: () => {
        setOverrides((o) => clearSuspect(o, id));
      },
    },
  ];

  const slideActions = (key: CarouselKey, id: string): ViewerAction[] => {
    const order = orderOf(key);
    const slide = editableOf(plan, key)?.carousel?.slides.find((s) => s.itemId === id);
    const actions: ViewerAction[] = [];
    if (order[0] !== id) {
      actions.push({
        id: 'cover',
        label: t('review.slide.setCover'),
        onSelect: () => {
          setOverrides((o) => setCover(o, key, order, id));
        },
      });
    }
    if (slide !== undefined) {
      const fit = slide.mode === 'fit';
      actions.push({
        id: 'mode',
        label: t(fit ? 'review.slide.toCrop' : 'review.slide.toFit'),
        onSelect: () => {
          setOverrides((o) => setSlideMode(o, key, id, fit ? 'crop' : 'fit'));
        },
      });
    }
    actions.push({
      id: 'replace',
      label: t('review.slide.replace'),
      closeAfter: true,
      onSelect: () => {
        setAfterViewer({ drawer: { key, from: id } });
      },
    });
    if (order.length > 1) {
      actions.push({
        id: 'remove',
        label: t('review.slide.remove'),
        onSelect: () => {
          setOverrides((o) => removeSlide(o, key, order, id));
        },
      });
    }
    return actions;
  };

  const actionsFor =
    (source: ViewerSource) =>
    (id: string): ReadonlyArray<ViewerAction> => {
      switch (source.kind) {
        case 'slides':
          return slideActions(source.key, id);
        case 'alternates':
          return [
            {
              id: 'choose',
              label: t('review.alternates.use'),
              closeAfter: true,
              onSelect: () => {
                choose(source.key, source.from, id);
                setAfterViewer({ drawer: null });
              },
            },
          ];
        case 'suspects':
          return suspectActions(id);
        case 'photos':
          return plan.suspects.some((s) => s.itemId === id) ? suspectActions(id) : [];
      }
    };

  const undated = visibleUndated(plan).length;
  const skippedOther = session.ingest.skippedOtherCount;
  const drawerAlternates = drawer === null ? [] : (editableOf(plan, drawer.key)?.alternates ?? []);

  return (
    <section className="flex flex-col gap-4" data-testid="screen-review">
      <h1 className="text-2xl font-semibold">{t('review.title')}</h1>
      <p className="sr-only" data-testid="review-chapters" data-count={plan.chapters.length}>
        {t('processing.partial.chapters', { n: plan.chapters.length })}
      </p>
      {(skippedOther > 0 || undated > 0) && (
        <div className="flex flex-col gap-1 text-sm text-neutral-700">
          {skippedOther > 0 && (
            <p data-testid="skipped-other">{t('summary.skippedOther', { n: skippedOther })}</p>
          )}
          {undated > 0 && (
            <p className="text-amber-800" data-testid="undated-warning">
              {t('review.undated', { n: undated })}
            </p>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={NAV_BUTTON}
          onClick={() => {
            go('export');
          }}
          data-testid="nav-export"
        >
          {t('export.title')}
        </button>
        <button
          type="button"
          className={NAV_BUTTON}
          onClick={() => {
            go('excluded');
          }}
          data-testid="nav-excluded"
        >
          {t('review.nav.excluded', { n: plan.excluded.length })}
        </button>
        <button type="button" className={NAV_BUTTON} onClick={reset} data-testid="restart">
          {t('app.restart')}
        </button>
        {DEBUG_MODE && (
          <button
            type="button"
            className={NAV_BUTTON}
            onClick={() => {
              downloadDebugReport(debugReport(session));
            }}
            data-testid="debug-report"
          >
            {t('review.debugReport')}
          </button>
        )}
      </div>
      <details className="rounded-lg border border-neutral-300 p-3" data-testid="review-settings">
        <summary className="cursor-pointer font-medium">{t('review.settings')}</summary>
        <div className="mt-3 flex flex-col gap-4">
          <TripSettingsForm />
          <button
            type="button"
            className={NAV_BUTTON}
            onClick={() => {
              rebuildNewSeed();
            }}
            data-testid="rebuild"
          >
            {t('settings.rebuild')}
          </button>
        </div>
      </details>
      {cards.map((model) => (
        <ChapterCard
          key={model.key}
          model={model}
          look={plan.look}
          onOpen={(source, index) => {
            setViewer({ source, index });
          }}
          onReplace={(key, from) => {
            setDrawer({ key, from });
          }}
        />
      ))}
      {drawer !== null && (
        <AlternatesDrawer
          alternates={drawerAlternates}
          nearDuplicates={nearDups}
          onChoose={(id) => {
            choose(drawer.key, drawer.from, id);
            setDrawer(null);
          }}
          onOpen={(index) => {
            setViewer({ source: { kind: 'alternates', ...drawer }, index });
          }}
          onClose={() => {
            setDrawer(null);
          }}
        />
      )}
      {viewer !== null && (
        <PhotoViewer
          itemIds={listOf(plan, viewer.source)}
          startIndex={viewer.index}
          actionsFor={actionsFor(viewer.source)}
          onClose={closeViewer}
        />
      )}
    </section>
  );
}
