import { CAROUSEL_SIZE_MAX, isEnhanceEnabled, type TripPlan } from '@trip-pack/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { FEATURES } from '../app/features';
import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { AddPhotosDrawer } from '../components/AddPhotosDrawer';
import { AlternatesDrawer } from '../components/AlternatesDrawer';
import { CarouselEditor } from '../components/CarouselEditor';
import { PhotoViewer, type ViewerAction } from '../components/PhotoViewer';
import { Button } from '../components/ui/Button';
import { ChevronRightIcon } from '../components/ui/icons';
import { FOCUS_RING } from '../components/ui/styles';
import { DEBUG_MODE, debugReport, downloadDebugReport } from '../debug/debugMode';
import {
  type AddCandidate,
  type AddContext,
  alternateCandidates,
  tripCandidates,
} from '../review/addCandidates';
import { chapterSuspects, nearDuplicateIds, visibleUndated } from '../review/chapterInfo';
import {
  addSlide,
  type CarouselKey,
  clearSuspect,
  confirmSuspects,
  moveCarousel,
  removeSlide,
  replaceSlide,
  setCover,
  setItemEnhance,
  setSlideMode,
} from '../review/edits';
import { GroupChips } from '../review/GroupChips';
import { type ChapterSuspects, GroupView } from '../review/GroupView';
import { type EntryModel, reviewModel, type RowModel, selectedEntry } from '../review/layout';
import type { ImageAdjust } from '../review/mediaService';
import type { ReviewStats } from '../review/navText';
import { Sidebar } from '../review/Sidebar';
import { TripSettingsButton } from '../review/TripSettingsButton';
import { useStartWall, useTripName } from '../review/useReviewData';
import { type AddSource, editableOf, listOf, type ViewerSource } from '../review/viewerSource';

type Drawer = { readonly key: CarouselKey; readonly from: string };
type Viewer = { readonly source: ViewerSource; readonly index: number };
/** Dialog changes applied once the viewer has closed (`undefined` = leave as is). */
type AfterViewer = {
  readonly drawer?: Drawer | null;
  readonly adder?: CarouselKey | null;
  /** Carousel that became full: focus its first slide (its «Добавить фото» tile is gone). */
  readonly refocus?: CarouselKey;
};

/** Focus fallback after the picker closed at 20 slides: the carousel's first slide. */
function focusFirstSlide(key: CarouselKey): void {
  const row = [...document.querySelectorAll<HTMLElement>('[data-testid="carousel-row"]')].find(
    (el) => el.dataset['key'] === key,
  );
  row?.querySelector<HTMLElement>('[data-testid="slide-open"]')?.focus();
}

/** Suspects of the entry's chapters (prd 3.11.6), chapters without any left out. */
function entrySuspects(plan: TripPlan, entry: EntryModel | null): ChapterSuspects[] {
  if (entry === null) return [];
  return entry.chapterIds.flatMap((chapterId) => {
    const chapter = plan.chapters.find((c) => c.id === chapterId);
    const ids = chapter === undefined ? [] : chapterSuspects(chapter, plan);
    return ids.length === 0 ? [] : [{ chapterId, ids }];
  });
}

/** Undated / skipped-files notes (prd 3.1.2, 2.3). */
function Notes({ plan }: { plan: TripPlan }) {
  const skippedOther = useApp((s) => s.session?.ingest.skippedOtherCount ?? 0);
  const undated = visibleUndated(plan).length;
  if (skippedOther === 0 && undated === 0) return null;
  return (
    <div className="flex flex-col gap-1 rounded-btn bg-note px-4 py-3 text-[13px] text-soft">
      {skippedOther > 0 && (
        <p data-testid="skipped-other">{t('summary.skippedOther', { n: skippedOther })}</p>
      )}
      {undated > 0 && <p data-testid="undated-warning">{t('review.undated', { n: undated })}</p>}
    </div>
  );
}

/** «Начать заново», «О программе» and (debug builds) the debug report. */
function SecondaryLinks() {
  const session = useApp((s) => s.session);
  const go = useApp((s) => s.go);
  const reset = useApp((s) => s.reset);
  return (
    <div className="-ml-3 flex flex-wrap gap-1">
      <Button variant="ghost" size="sm" onClick={reset} data-testid="restart">
        {t('app.restart')}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          go('about');
        }}
        data-testid="nav-about"
      >
        {t('app.nav.about')}
      </Button>
      {DEBUG_MODE && session !== null && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            downloadDebugReport(debugReport(session));
          }}
          data-testid="debug-report"
        >
          {t('review.debugReport')}
        </Button>
      )}
    </div>
  );
}

/** Phones and tablets (prd 3.22.6.9): the bottom bar «Исключено · {n}» →. */
function BottomBar({ excluded }: { excluded: number }) {
  const go = useApp((s) => s.go);
  return (
    <div className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-page lg:hidden">
      <button
        type="button"
        onClick={() => {
          go('excluded');
        }}
        className={`flex h-[52px] w-full items-center justify-between px-4 text-sm font-medium text-nav-fg ${FOCUS_RING}`}
        data-testid="nav-excluded-mobile"
      >
        {t('review.header.excluded', { n: excluded })}
        <ChevronRightIcon />
      </button>
    </div>
  );
}

/** Trip stats of the sidebar (prd 3.22.6.2, photos only per 3.22.6.10). */
function useStats(model: ReturnType<typeof reviewModel> | null): ReviewStats {
  const items = useApp((s) => s.session?.items);
  const files = useMemo(() => (items ?? []).filter((i) => i.kind === 'photo').length, [items]);
  return {
    files,
    best: model?.bestCount ?? 0,
    groups: model?.groupCount ?? 0,
    carousels: model?.carouselCount ?? 0,
  };
}

/**
 * Review screen (prd 3.22.6): the sidebar (trip name, stats, «Настройки поездки», «Итоги поездки»
 * and the day groups) or the group chips on phones; the selected group with the «Формат» selector
 * and its carousels in publication order (drag / Alt+↑↓ within the group, prd 3.22.6.6), each
 * with «Изменить» (the carousel editor, prd 3.11.2) and «Сохранить»; the full-screen preview (prd
 * 3.11.5), the alternates drawer and the «Добавить фото» picker (prd 3.19.3). Video items are not
 * shown (prd 3.22.6.10).
 */
export function Review() {
  const plan = useApp((s) => s.plan);
  const session = useApp((s) => s.session);
  const overrides = useApp((s) => s.overrides);
  const picked = useApp((s) => s.reviewGroup);
  const selectReviewGroup = useApp((s) => s.selectReviewGroup);
  const setOverrides = useApp((s) => s.setOverrides);
  const go = useApp((s) => s.go);
  const startWall = useStartWall();
  const tripName = useTripName();
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  /** Carousel whose «Добавить фото» picker is open (prd 3.19.3). */
  const [adder, setAdder] = useState<CarouselKey | null>(null);
  /** Carousel whose editor («Изменить») is open. */
  const [editing, setEditing] = useState<CarouselKey | null>(null);
  /** Polite announcement of a carousel move (prd 3.22.6.6). */
  const [announce, setAnnounce] = useState('');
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
  const model = useMemo(
    () => (plan === null ? null : reviewModel(plan, overrides, startWall)),
    [plan, overrides, startWall],
  );
  const stats = useStats(model);
  const entry = model === null ? null : selectedEntry(model.entries, picked);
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

  if (plan === null || session === null || addContext === null || model === null) return null;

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

  /** prd 3.22.6.6: moves within the group; a drop outside it is refused (announced). */
  const move = (key: CarouselKey, toIndex: number | null): void => {
    const rows = entry?.rows ?? [];
    const row = rows.find((r) => r.key === key);
    if (row === undefined || entry === null) return;
    if (toIndex === null) {
      setAnnounce(t('review.row.moveRefused'));
      return;
    }
    const layout = model.layout;
    setOverrides((o) => moveCarousel(o, layout, key, toIndex, entry.key));
    setAnnounce(t('review.row.moved', { title: row.title, n: toIndex + 1, total: rows.length }));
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
    if (slide !== undefined && plan.format !== 'original') {
      // prd 3.22.3: no crop/fit toggle for «Без обрезки»
      const fit = slide.mode === 'fit';
      actions.push({
        id: 'mode',
        label: fit ? t('review.slide.toCrop', { format: plan.format }) : t('review.slide.toFit'),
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

  const renderEditor = (row: RowModel) => (
    <CarouselEditor
      carouselKey={row.key}
      carousel={row.carousel}
      look={plan.look}
      format={plan.format}
      title={row.title}
      excludedFromExport={row.excluded}
      onOpenSlide={(index) => {
        setViewer({ source: { kind: 'slides', key: row.key }, index });
      }}
      onReplace={(itemId) => {
        setDrawer({ key: row.key, from: itemId });
      }}
      onAdd={() => {
        setAdder(row.key);
      }}
    />
  );

  const drawerAlternates = drawer === null ? [] : (editableOf(plan, drawer.key)?.alternates ?? []);
  const adderCount = adder === null ? 0 : orderOf(adder).length;
  const viewerIds =
    viewer === null
      ? []
      : viewer.source.kind === 'add'
        ? (addLists?.ids[viewer.source.tab] ?? [])
        : listOf(plan, viewer.source);
  const selectedKey = entry?.key ?? null;
  const select = (key: string): void => {
    selectReviewGroup(key);
    setEditing(null);
  };

  return (
    <section className="flex flex-col lg:flex-row lg:items-stretch" data-testid="screen-review">
      <p className="sr-only" data-testid="review-chapters" data-count={plan.chapters.length}>
        {t('processing.partial.chapters', { n: plan.chapters.length })}
      </p>
      <aside className="hidden lg:sticky lg:top-16 lg:block lg:h-[calc(100dvh-4rem)] lg:w-[260px] lg:shrink-0 lg:overflow-y-auto lg:border-r lg:border-line lg:pt-7 lg:pr-4 lg:pb-7 lg:pl-7">
        <Sidebar
          tripName={tripName}
          stats={stats}
          entries={model.entries}
          selectedKey={selectedKey}
          onSelect={select}
          footer={<SecondaryLinks />}
        />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col gap-6 px-4 pt-4 pb-24 lg:px-9 lg:py-7">
        <div className="flex flex-col gap-2 lg:hidden">
          <GroupChips entries={model.entries} selectedKey={selectedKey} onSelect={select} />
          <TripSettingsButton className="-ml-3 self-start" />
        </div>
        <Notes plan={plan} />
        <p className="sr-only" aria-live="polite" data-testid="review-announce">
          {announce}
        </p>
        {entry !== null && (
          <GroupView
            key={entry.key}
            entry={entry}
            look={plan.look}
            format={plan.format}
            suspects={entrySuspects(plan, entry)}
            editingKey={editing}
            onEdit={setEditing}
            renderEditor={renderEditor}
            onOpenSlide={(key, index) => {
              setViewer({ source: { kind: 'slides', key }, index });
            }}
            onOpenSuspect={(chapterId, index) => {
              setViewer({ source: { kind: 'suspects', key: chapterId }, index });
            }}
            onAdd={setAdder}
            onSave={() => {
              go('export'); // placeholder until the per-carousel save of prd 3.22.7.1 (T64)
            }}
            onMove={move}
          />
        )}
        <div className="lg:hidden">
          <SecondaryLinks />
        </div>
      </div>
      <BottomBar excluded={plan.excluded.length} />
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
