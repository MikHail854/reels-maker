import {
  CAROUSEL_SIZE_MAX,
  isEnhanceEnabled,
  type MediaItem,
  SUMMARY_KEY,
  type TripPlan,
} from '@trip-pack/core';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';

import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { AddPhotosDrawer } from '../components/AddPhotosDrawer';
import { AlternatesDrawer } from '../components/AlternatesDrawer';
import { type CardModel, ChapterCard } from '../components/ChapterCard';
import { PhotoViewer, type ViewerAction } from '../components/PhotoViewer';
import { TripSettingsForm } from '../components/TripSettingsForm';
import type { TripSession } from '../pipeline/session';
import {
  type AddCandidate,
  type AddContext,
  alternateCandidates,
  tripCandidates,
} from '../review/addCandidates';
import {
  chapterDates,
  chapterSuspects,
  excludedCounts,
  nearDuplicateIds,
  visibleUndated,
} from '../review/chapterInfo';
import {
  addSlide,
  type CarouselKey,
  clearSuspect,
  confirmSuspects,
  enhanceStrength,
  removeSlide,
  replaceSlide,
  setCover,
  setEnhanceStrength,
  setItemEnhance,
  setSlideMode,
  setTripEnhance,
  tripEnhanceOn,
} from '../review/edits';
import type { ImageAdjust } from '../review/mediaService';
import { type AddSource, editableOf, listOf, type ViewerSource } from '../review/viewerSource';
import { DEBUG_MODE, debugReport, downloadDebugReport } from '../debug/debugMode';
import { NAV_BUTTON } from './navButton';
import { FEATURES } from '../app/features';

type Drawer = { readonly key: CarouselKey; readonly from: string };
type Viewer = { readonly source: ViewerSource; readonly index: number };
/** Dialog changes applied once the viewer has closed (`undefined` = leave as is). */
type AfterViewer = {
  readonly drawer?: Drawer | null;
  readonly adder?: CarouselKey | null;
  /** Carousel that became full: focus its first slide (its «Добавить фото» button is gone). */
  readonly refocus?: CarouselKey;
};

/** Slider writes are debounced so dragging does not rebuild the plan on every step (UI value). */
const STRENGTH_DEBOUNCE_MS = 200;

/**
 * Review toolbar of the auto-enhance (prd 3.20.7): the trip switch «Автоулучшение» (prd 3.20.5:
 * clears every carousel / photo switch) and the slider «Сила» 0–100 % in steps of 10; slider
 * writes are debounced and flushed on release / unmount.
 */
function EnhanceToolbar() {
  const setOverrides = useApp((s) => s.setOverrides);
  const on = useApp((s) => tripEnhanceOn(s.overrides));
  const stored = useApp((s) => Math.round(enhanceStrength(s.overrides) * 100));
  const [draft, setDraft] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<number | null>(null);
  const switchId = useId();
  const sliderId = useId();
  const percent = draft ?? stored;

  const flush = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    const value = pending.current;
    pending.current = null;
    if (value === null) return;
    setOverrides((o) => setEnhanceStrength(o, value / 100));
    setDraft(null);
  }, [setOverrides]);

  useEffect(() => flush, [flush]);

  const change = (value: number): void => {
    setDraft(value);
    pending.current = value;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(flush, STRENGTH_DEBOUNCE_MS);
  };

  return (
    <div
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-neutral-300 p-3"
      data-testid="enhance-toolbar"
    >
      <div className="flex items-center gap-2">
        <input
          id={switchId}
          type="checkbox"
          role="switch"
          checked={on}
          onChange={(e) => {
            const enabled = e.target.checked;
            setOverrides((o) => setTripEnhance(o, enabled));
          }}
          className="h-4 w-4"
          data-testid="trip-enhance"
        />
        <label htmlFor={switchId} className="text-sm font-medium">
          {t('review.enhance.trip')}
        </label>
      </div>
      <div className="flex min-w-48 flex-1 items-center gap-2">
        <label htmlFor={sliderId} className="text-sm">
          {t('review.enhance.strength')}
        </label>
        <input
          id={sliderId}
          type="range"
          min={0}
          max={100}
          step={10}
          value={percent}
          aria-valuetext={t('review.enhance.strengthValue', { n: percent })}
          onChange={(e) => {
            change(Number(e.target.value));
          }}
          onPointerUp={flush}
          onKeyUp={flush}
          onBlur={flush}
          className="min-w-0 flex-1"
          data-testid="enhance-strength"
        />
        <output htmlFor={sliderId} className="w-12 text-right text-sm tabular-nums">
          {t('review.enhance.strengthValue', { n: percent })}
        </output>
      </div>
    </div>
  );
}

/** Focus fallback after the picker closed at 20 slides: the carousel's first slide. */
function focusFirstSlide(key: CarouselKey): void {
  const card = [...document.querySelectorAll<HTMLElement>('[data-key]')].find(
    (el) => el.dataset['key'] === key,
  );
  card?.querySelector<HTMLElement>('[data-testid="slide-open"]')?.focus();
}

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
 * (prd 3.11.5), the alternates drawer and the «Добавить фото» picker (prd 3.19.3); skipped-files / undated notes; links to Excluded and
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
  /** Carousel whose «Добавить фото» picker is open (prd 3.19.3). */
  const [adder, setAdder] = useState<CarouselKey | null>(null);
  /**
   * Drawer change applied after the viewer has closed (so focus moves from the viewer to the next
   * dialog): open the replace drawer for a slide, or close a drawer after a choice.
   */
  const [afterViewer, setAfterViewer] = useState<AfterViewer | null>(null);
  /** Carousel whose first slide gets focus once the full picker has closed. */
  const refocus = useRef<CarouselKey | null>(null);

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

  const addContext = useMemo<AddContext | null>(
    () =>
      plan === null || session === null ? null : { plan, items, overrides: session.overrides },
    [plan, session, items],
  );

  /** Candidate lists of the open picker (or the preview over them), built once per plan change. */
  const addKey = adder ?? (viewer?.source.kind === 'add' ? viewer.source.key : null);
  const addLists = useMemo(() => {
    if (addContext === null || addKey === null) return null;
    const alternates = alternateCandidates(addContext, addKey);
    const groups = tripCandidates(addContext, addKey);
    const all = groups.flatMap((g) => g.candidates);
    const byId = new Map([...all, ...alternates].map((c) => [c.itemId, c]));
    const ids = {
      alternates: alternates.map((c) => c.itemId),
      all: all.map((c) => c.itemId),
    } as const;
    return { alternates, groups, byId, ids };
  }, [addContext, addKey]);

  const closeViewer = useCallback(() => {
    setViewer(null);
    if (afterViewer?.drawer !== undefined) setDrawer(afterViewer.drawer);
    if (afterViewer?.adder !== undefined) setAdder(afterViewer.adder);
    if (afterViewer?.refocus !== undefined) refocus.current = afterViewer.refocus;
    setAfterViewer(null);
  }, [afterViewer]);

  // The picker's carousel no longer exists (e.g. after «Пересобрать»): close it (state adjusted
  // during render, React's pattern for derived resets).
  if (adder !== null && plan !== null && (editableOf(plan, adder)?.carousel ?? null) === null) {
    setAdder(null);
  }

  useEffect(() => {
    const key = refocus.current;
    if (key === null || adder !== null || viewer !== null) return;
    refocus.current = null;
    focusFirstSlide(key);
  }, [adder, viewer]);

  if (plan === null || session === null || addContext === null) return null;

  const orderOf = (key: CarouselKey): string[] =>
    editableOf(plan, key)?.carousel?.slides.map((s) => s.itemId) ?? [];

  const choose = (key: CarouselKey, from: string, to: string): void => {
    const order = orderOf(key);
    setOverrides((o) => replaceSlide(o, key, order, from, to, nearDups.has(to)));
  };

  /** Adds a picked photo (prd 3.19.4); true when the carousel is then full (the picker closes). */
  const add = (key: CarouselKey, candidate: AddCandidate): boolean => {
    const order = orderOf(key);
    setOverrides((o) => addSlide(o, key, order, candidate.itemId, candidate.how));
    return order.length + 1 >= CAROUSEL_SIZE_MAX;
  };

  const addActions = (source: AddSource, id: string): ViewerAction[] => {
    const candidate = addLists?.byId.get(id);
    if (candidate === undefined) return [];
    const fills = orderOf(source.key).length + 1 >= CAROUSEL_SIZE_MAX; // prd 3.19.3: closes at 20
    return [
      {
        id: 'add',
        label: t('review.add.add'),
        closeAfter: fills,
        onSelect: () => {
          add(source.key, candidate);
          if (fills) setAfterViewer({ adder: null, refocus: source.key });
        },
      },
    ];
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
    const enhanced = isEnhanceEnabled(session.overrides.enhance, key, id); // prd 3.20.5
    const actions: ViewerAction[] = FEATURES.autoEnhance
      ? [
          {
            id: 'enhance',
            label: t(enhanced ? 'review.enhance.itemOn' : 'review.enhance.itemOff'),
            onSelect: () => {
              setOverrides((o) => setItemEnhance(o, key, id, !enhanced));
            },
          },
        ]
      : [];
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
        case 'add':
          return addActions(source, id);
      }
    };

  /** Slides viewer: the slide's final colour + the trip look (prd 3.20.7); other lists: plain. */
  const adjustFor =
    FEATURES.autoEnhance && viewer?.source.kind === 'slides'
      ? (() => {
          const key = viewer.source.key;
          return (id: string): ImageAdjust | null => {
            const slide = editableOf(plan, key)?.carousel?.slides.find((s) => s.itemId === id);
            return slide === undefined ? null : { color: slide.color, look: plan.look };
          };
        })()
      : undefined;

  const undated = visibleUndated(plan).length;
  const skippedOther = session.ingest.skippedOtherCount;
  const drawerAlternates = drawer === null ? [] : (editableOf(plan, drawer.key)?.alternates ?? []);
  const adderCount = adder === null ? 0 : orderOf(adder).length;
  const viewerIds =
    viewer === null
      ? []
      : viewer.source.kind === 'add'
        ? (addLists?.ids[viewer.source.tab] ?? [])
        : listOf(plan, viewer.source);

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
      {FEATURES.autoEnhance && <EnhanceToolbar />}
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
          onAdd={(key) => {
            setAdder(key);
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
      {adder !== null && adderCount > 0 && (
        <AddPhotosDrawer
          count={adderCount}
          alternates={addLists?.alternates ?? []}
          groups={addLists?.groups ?? []}
          onAdd={(candidate) => {
            if (!add(adder, candidate)) return;
            refocus.current = adder;
            setAdder(null);
          }}
          onOpen={(tab, index) => {
            setViewer({ source: { kind: 'add', key: adder, tab }, index });
          }}
          onClose={() => {
            setAdder(null);
          }}
        />
      )}
      {viewer !== null && (
        <PhotoViewer
          itemIds={viewerIds}
          startIndex={viewer.index}
          actionsFor={actionsFor(viewer.source)}
          onClose={closeViewer}
          {...(adjustFor === undefined ? {} : { adjustFor })}
        />
      )}
    </section>
  );
}
