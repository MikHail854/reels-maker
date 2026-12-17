import {
  keptIdentities,
  photoKind,
  isWasteScene,
  snapshotFactor,
  SUMMARY_KEY,
  CAROUSEL_SIZE_MAX,
  isEnhanceEnabled,
  type TripPlan,
} from '@trip-pack/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { DEV_TOOLS } from '../app/devTools';
import { FEATURES } from '../app/features';
import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { AddPhotosDrawer } from '../components/AddPhotosDrawer';
import { AlternatesDrawer } from '../components/AlternatesDrawer';
import { CarouselEditor } from '../components/CarouselEditor';
import { PhotoViewer, type ViewerAction } from '../components/PhotoViewer';
import { ReelMaker } from '../components/ReelMaker';
import { saveCarouselJobs } from '../pipeline/exportWiring';
import { Button } from '../components/ui/Button';
import { ToastHost } from '../components/ui/ToastHost';
import { useToastQueue } from '../components/ui/toastQueue';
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
  moveCarousel,
  replaceSlide,
  setCover,
  setItemEnhance,
} from '../review/edits';
import { GroupChips } from '../review/GroupChips';
import { type ChapterSuspects, GroupView } from '../review/GroupView';
import {
  type EntryModel,
  reviewModel,
  type RowModel,
  SECTION_ALL,
  SECTION_REELS,
  selectedView,
} from '../review/layout';
import type { ImageAdjust } from '../review/mediaService';
import type { ReviewStats } from '../review/navText';
import { ReviewSections, Sidebar } from '../review/Sidebar';
import { TripSettingsButton } from '../review/TripSettingsButton';
import { PerformanceReport } from '../components/PerformanceReport';
import { usePlanCaptions, useStartWall, useTripName } from '../review/useReviewData';
import { editableOf, listOf, type ViewerSource } from '../review/viewerSource';

type Drawer = { readonly key: CarouselKey; readonly from: string };
type Viewer = { readonly source: ViewerSource; readonly index: number };
/** Focus fallback after the picker closed at 20 slides: the carousel's first slide. */
function focusFirstSlide(key: CarouselKey): void {
  const row = [...document.querySelectorAll<HTMLElement>('[data-testid="carousel-row"]')].find(
    (el) => el.dataset['key'] === key,
  );
  row?.querySelector<HTMLElement>('[data-testid="slide-open"]')?.focus();
}

/** Suspects of the entry's chapters (prd 3.11.6), chapters without any left out. */
function entrySuspects(plan: TripPlan, entry: EntryModel): ChapterSuspects[] {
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
    // Sidebar (from 1024 px): full-width rows like the day groups above; phones: in a line.
    <div className="flex w-full flex-wrap max-lg:-ml-5 lg:flex-col lg:gap-0.5 lg:*:h-11 lg:*:w-full lg:*:justify-start lg:*:px-3">
      <Button variant="ghost" onClick={reset} data-testid="restart">
        {t('app.restart')}
      </Button>
      <Button
        variant="ghost"
        onClick={() => {
          go('about');
        }}
        data-testid="nav-about"
      >
        {t('app.nav.about')}
      </Button>
      {DEV_TOOLS && session?.timings && <PerformanceReport session={session} />}
      {DEBUG_MODE && session !== null && (
        <Button
          variant="ghost"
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
 * and the day groups) or the group chips on phones; every group (on open) or the selected one, with
 * the «Формат» selector and its carousels in publication order (drag / Alt+↑↓ within the group, prd 3.22.6.6), each
 * with «Изменить» (the carousel editor, prd 3.11.2) and «Сохранить» (prd 3.22.7.1); the full-screen preview (prd
 * 3.11.5), the alternates drawer and the «Добавить фото» picker (prd 3.19.3). Video items are not
 * shown (prd 3.22.6.10).
 */
export function Review() {
  const plan = useApp((s) => s.plan);
  const session = useApp((s) => s.session);
  const overrides = useApp((s) => s.overrides);
  const recentChoices = useRef(new Map<string, Set<string>>());
  const [source, setSource] = useState('');
  const picked = useApp((s) => s.reviewGroup);
  const selectReviewGroup = useApp((s) => s.selectReviewGroup);
  const setOverrides = useApp((s) => s.setOverrides);
  const startWall = useStartWall();
  const tripName = useTripName();
  const captions = usePlanCaptions();
  /** One toast for every shown group. */
  const toasts = useToastQueue();
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  /** Carousel whose «Добавить фото» picker is open (prd 3.19.3). */
  const [adder, setAdder] = useState<CarouselKey | null>(null);
  /** Carousel whose editor («Изменить») is open. */
  const [editing, setEditing] = useState<CarouselKey | null>(null);
  /** Polite announcement of a carousel move (prd 3.22.6.6). */
  const [announce, setAnnounce] = useState('');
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
    const ids = {
      alternates: alternates.map((c) => c.itemId),
      all: all.map((c) => c.itemId),
    } as const;
    return { alternates, groups, ids };
  }, [addContext, addKey]);

  const closeViewer = useCallback(() => {
    setViewer(null);
  }, []);

  // The picker's carousel no longer exists (e.g. after «Подобрать другие кадры»): close it (state adjusted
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
    const entry = model.entries.find((e) => e.rows.some((r) => r.key === key)) ?? null;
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

  /** Parked «Улучшение» switch of the shown slide (prd 3.20.5); the viewer has no other actions. */
  const actionsFor =
    FEATURES.autoEnhance && viewer?.source.kind === 'slides'
      ? (() => {
          const key = viewer.source.key;
          return (id: string): ReadonlyArray<ViewerAction> => {
            const enhanced = isEnhanceEnabled(session.overrides.enhance, key, id);
            return [
              {
                id: 'enhance',
                label: t(enhanced ? 'review.enhance.itemOn' : 'review.enhance.itemOff'),
                onSelect: () => {
                  setOverrides((o) => setItemEnhance(o, key, id, !enhanced));
                },
              },
            ];
          };
        })()
      : undefined;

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

  const mixed = new Map<string, string[]>();
  for (const job of saveCarouselJobs(session, plan)) {
    if (job.slides.some((slide) => 'encodeClip' in slide)) {
      mixed.set(
        job.key,
        job.slides.map((slide) => slide.itemId),
      );
    }
  }
  const renderEditor = (row: RowModel) => (
    <>
      {mixed.has(row.key) && (
        <button
          type="button"
          className="rounded-ctl bg-sel px-4 py-2"
          onClick={() => setViewer({ source: { kind: 'slides', key: row.key }, index: 0 })}
        >
          ▶ Посмотреть карусель с видео ({mixed.get(row.key)?.length})
        </button>
      )}
      <CarouselEditor
        carouselKey={row.key}
        carousel={row.carousel}
        look={plan.look}
        format={plan.format}
        title={row.title}
        excludedFromExport={row.excluded}
        onOpenSlide={(index) => {
          const id = row.carousel.slides[index]?.itemId;
          const position = id && mixed.get(row.key)?.indexOf(id);
          setViewer({
            source: { kind: 'slides', key: row.key },
            index: typeof position === 'number' && position >= 0 ? position : index,
          });
        }}
        onReplace={(itemId) => {
          setDrawer({ key: row.key, from: itemId });
        }}
        onAdd={() => {
          setAdder(row.key);
        }}
      />
    </>
  );

  const drawerAlternates = drawer === null ? [] : (editableOf(plan, drawer.key)?.alternates ?? []);
  const adderCount = adder === null ? 0 : orderOf(adder).length;
  const viewerIds =
    viewer === null
      ? []
      : viewer.source.kind === 'add'
        ? (addLists?.ids[viewer.source.tab] ?? [])
        : listOf(plan, viewer.source);

  const selectedKey = selectedView(model.entries, picked);
  const shownEntries =
    selectedKey === SECTION_ALL
      ? model.entries
      : model.entries.filter((e) => e.key === selectedKey);
  const rows = model.entries.flatMap((e) => e.rows);
  const reelTrip = plan.trips?.find((t) => 'scope:' + t.key === source);
  const reelRow = rows.find((r) => r.key === source);
  const trips = model.entries.filter((e) => e.tripHeading);
  const remix = (row: RowModel) => {
    const order = orderOf(row.key);
    const scope = plan.trips?.find((t) => t.key === row.key || t.chapterIds.includes(row.key));
    const own = new Set(
      plan.chapters.filter((c) => scope?.chapterIds.includes(c.id)).flatMap((c) => c.itemIds),
    );
    const identities = keptIdentities(
      session.items.filter((i) => !scope || own.has(i.id)).filter((i) => i.kind === 'photo'),
      new Set(plan.excluded.map((e) => e.itemId)),
    );
    const pool = alternateCandidates(addContext, row.key).filter((c) => {
      const item = items.get(c.itemId);
      if (c.how !== 'kept' || item?.kind !== 'photo' || !item.features || nearDups.has(c.itemId))
        return false;
      const f = item.features;
      const kind = photoKind(f, identities.byId.get(item.id) ?? null).kind;
      return (
        kind !== 'stranger' &&
        (kind === 'people' ||
          (!isWasteScene(f.embedding) && snapshotFactor(f.embedding, null) > 0.7))
      );
    });
    const recent = recentChoices.current.get(row.key) ?? new Set<string>();
    pool.sort((a, b) => Number(recent.has(a.itemId)) - Number(recent.has(b.itemId)));
    const limit = Math.min(pool.length, Math.ceil(order.length / 3));
    const swaps: { index: number; to: string }[] = [];
    if (row.key === SUMMARY_KEY && plan.trips) {
      const owner = new Map<string, string>();
      for (const chapter of plan.chapters) {
        const trip = plan.trips.find((t) => t.chapterIds.includes(chapter.id));
        if (trip) for (const id of chapter.itemIds) owner.set(id, trip.key);
      }
      for (const [index, id] of order.entries()) {
        if (swaps.length >= limit) break;
        const match = pool.findIndex((c) => owner.get(c.itemId) === owner.get(id));
        if (match >= 0) swaps.push({ index, to: pool.splice(match, 1)[0]!.itemId });
      }
    } else {
      for (let i = 0; i < limit; i++)
        swaps.push({ index: Math.floor((i * order.length) / limit), to: pool[i]!.itemId });
    }
    const count = swaps.length;
    if (!count) {
      if (order.length < 2) return 'Нет других подходящих кадров';
      setOverrides((o) => setCover(o, row.key, order, order[1]!));
      return 'Других кадров нет. Изменена обложка';
    }
    recentChoices.current.set(row.key, new Set([...recent, ...order]));
    setOverrides((o) => {
      let next = o;
      const current = [...order];
      for (const { index, to } of swaps) {
        next = replaceSlide(next, row.key, current, current[index]!, to, false);
        current[index] = to;
      }
      return next;
    });
    return 'Подборка обновлена · заменено кадров ' + count;
  };

  const select = (key: string): void => {
    selectReviewGroup(key);
    setEditing(null);
    // The views differ a lot in height: start the new one from its title.
    if (key !== selectedKey) window.scrollTo({ top: 0 });
  };

  return (
    <section className="flex flex-col lg:flex-row lg:items-stretch" data-testid="screen-review">
      <p className="sr-only" data-testid="review-chapters" data-count={plan.chapters.length}>
        {t('processing.partial.chapters', { n: plan.chapters.length })}
      </p>
      <aside className="hidden lg:sticky lg:top-16 lg:block lg:h-[calc(100dvh-4rem)] lg:w-[260px] lg:shrink-0 lg:overflow-y-auto lg:border-r lg:border-line lg:pt-7 lg:pr-4 lg:pb-7 lg:pl-7">
        <Sidebar
          tripName={trips.length > 1 ? (overrides.tripName ?? 'Мои поездки') : tripName}
          stats={stats}
          entries={model.entries}
          selectedKey={selectedKey}
          onSelect={select}
          footer={<SecondaryLinks />}
        />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col gap-6 px-4 pt-4 pb-24 lg:px-9 lg:py-7">
        <div className="flex flex-col gap-2 lg:hidden">
          <ReviewSections selected={selectedKey} select={select} />
          <GroupChips entries={model.entries} selectedKey={selectedKey} onSelect={select} />
          <TripSettingsButton className="-ml-3 self-start" />
        </div>
        <Notes plan={plan} />
        <p className="sr-only" aria-live="polite" data-testid="review-announce">
          {announce}
        </p>
        {selectedKey === SECTION_REELS ? (
          <section className="flex flex-col gap-4">
            <h1 className="text-2xl font-semibold">Рилсы</h1>
            <label className="flex flex-col gap-2 text-sm">
              Материал для ролика
              <select
                className="rounded-btn border border-line bg-page p-3"
                value={reelTrip ? source : (reelRow?.key ?? '')}
                onChange={(e) => setSource(e.target.value)}
              >
                <option value="">Все фото и видео</option>
                {plan.trips?.map((t) => (
                  <option key={t.key} value={'scope:' + t.key}>
                    {t.name}
                  </option>
                ))}
                {rows.map((r) => (
                  <option key={r.key} value={r.key}>
                    {r.number} · {r.title}
                  </option>
                ))}
              </select>
            </label>
            <ReelMaker
              key={source}
              {...(reelTrip ? { chapterIds: reelTrip.chapterIds } : {})}
              session={session}
              {...(reelRow
                ? { ids: mixed.get(reelRow.key) ?? reelRow.carousel.slides.map((s) => s.itemId) }
                : {})}
            />
          </section>
        ) : (
          shownEntries.map((entry, index) => (
            <section key={entry.key} className="space-y-4">
              {entry.tripHeading && (
                <h2 className="border-t border-line pt-5 text-lg font-semibold">
                  {entry.tripHeading}
                </h2>
              )}
              <GroupView
                key={entry.key}
                entry={entry}
                showFormat={index === 0}
                toasts={toasts}
                onRemix={remix}
                look={plan.look}
                format={plan.format}
                captions={captions}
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
                onMove={move}
              />
            </section>
          ))
        )}
        <div className="lg:hidden">
          <SecondaryLinks />
        </div>
      </div>
      <ToastHost toasts={toasts} />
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
          itemIds={
            viewer.source.kind === 'slides'
              ? (mixed.get(viewer.source.key) ?? viewerIds)
              : viewerIds
          }
          clipFiles={session.ingest.files}
          startIndex={viewer.index}
          {...(actionsFor === undefined ? {} : { actionsFor })}
          onClose={closeViewer}
          {...(adjustFor === undefined ? {} : { adjustFor })}
        />
      )}
    </section>
  );
}
