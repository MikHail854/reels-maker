import { CAROUSEL_SIZE_MAX, type ExcludeReason } from '@trip-pack/core';
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';

import { type MessageKey, t } from '../app/i18n/ru';
import { reasonKey } from '../excluded/groups';
import type { AddCandidate, AddTab, CandidateBadge, CandidateGroup } from '../review/addCandidates';
import { useDialogFocus } from './ui/useDialogFocus';
import { PhotoThumb } from './SlideThumb';

/** Candidates shown per page, per tab (prd 3.19.3: 60 with «Показать ещё»). */
const ADD_PAGE = 60;

const BUTTON =
  'rounded-md border border-neutral-300 px-3 py-1.5 text-sm font-medium hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';
const TAB =
  'rounded-md px-3 py-1.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';

type AddPhotosDrawerProps = {
  /** Current slide count of the carousel (header counter «N из 20»). */
  readonly count: number;
  /** «Запасные» candidates (prd 3.19.3). */
  readonly alternates: ReadonlyArray<AddCandidate>;
  /** «Все фото поездки» groups (prd 3.19.3). */
  readonly groups: ReadonlyArray<CandidateGroup>;
  readonly onAdd: (candidate: AddCandidate) => void;
  /** Opens the full-screen preview over the list of `tab` at `index` (prd 3.11.5). */
  readonly onOpen: (tab: AddTab, index: number) => void;
  readonly onClose: () => void;
};

/** Singular badge labels of the restorable reasons (prd 2.3); others fall back to the bin label. */
const REASON_BADGE: Partial<Record<ExcludeReason, MessageKey>> = {
  near_duplicate: 'review.add.reason.near_duplicate',
  blurry: 'review.add.reason.blurry',
  dark: 'review.add.reason.dark',
  accidental: 'review.add.reason.accidental',
  screenshot: 'review.add.reason.screenshot',
  document: 'review.add.reason.document',
};

function badgeText(badge: CandidateBadge): string {
  switch (badge.kind) {
    case 'nearDuplicate':
      return t('review.alternates.nearDuplicate');
    case 'suspect':
      return t('review.add.suspect');
    case 'excluded':
      return t(REASON_BADGE[badge.reason] ?? reasonKey(badge.reason));
  }
}

type TileProps = {
  readonly candidate: AddCandidate;
  readonly index: number;
  readonly onAdd: () => void;
  readonly onOpen: () => void;
};

function CandidateTile({ candidate, index, onAdd, onOpen }: TileProps) {
  const { itemId, badge } = candidate;
  return (
    <li className="flex flex-col gap-1" data-testid="add-candidate" data-item-id={itemId}>
      <div className="relative">
        <PhotoThumb
          itemId={itemId}
          label={t('review.photo.open', { n: index + 1 })}
          onOpen={onOpen}
          testId="add-candidate-open"
        />
        {badge !== null && (
          <span
            className="absolute top-1 left-1 rounded bg-amber-200 px-1 text-xs text-amber-900"
            data-testid="add-candidate-badge"
          >
            {badgeText(badge)}
          </span>
        )}
      </div>
      <button
        type="button"
        onClick={onAdd}
        aria-label={t('review.add.addLabel', { n: index + 1 })}
        className={BUTTON}
        data-testid="add-candidate-add"
      >
        {t('review.add.add')}
      </button>
    </li>
  );
}

const GRID = 'grid grid-cols-3 gap-2 sm:grid-cols-5';
const TABS: ReadonlyArray<AddTab> = ['alternates', 'all'];

/** After an add: the flat index of the added tile and its id (it leaves the list). */
type Refocus = { readonly index: number; readonly itemId: string };

/** One page window over the flattened groups: each group keeps only its shown candidates. */
function visibleGroups(
  groups: ReadonlyArray<CandidateGroup>,
  shown: number,
): Array<{ group: CandidateGroup; offset: number; candidates: ReadonlyArray<AddCandidate> }> {
  let offset = 0;
  return groups.flatMap((group) => {
    const start = offset;
    offset += group.candidates.length;
    const visible = group.candidates.slice(0, Math.max(0, shown - start));
    return visible.length === 0 ? [] : [{ group, offset: start, candidates: visible }];
  });
}

/**
 * «Добавить фото» picker (prd 3.19.3): tabs «Запасные» (default) / «Все фото поездки», 60 lazy
 * thumbnails per page with «Показать ещё», «Добавить» under each thumbnail (the picker stays open),
 * a tap opens the full-screen preview over the tab's list; header counter «N из 20». Esc or a click on the backdrop closes;
 * focus is trapped and restored.
 */
export function AddPhotosDrawer({
  count,
  alternates,
  groups,
  onAdd,
  onOpen,
  onClose,
}: AddPhotosDrawerProps) {
  const ref = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Partial<Record<AddTab, HTMLButtonElement | null>>>({});
  const trapTab = useDialogFocus(ref);
  const [refocus, setRefocus] = useState<Refocus | null>(null);

  // After an add the tile is gone (the lists changed): focus the «Добавить» button now at the same
  // flat index, else the previous one, else the panel (a kept tile — add ignored — keeps focus).
  useEffect(() => {
    const panel = panelRef.current;
    if (refocus === null || panel === null) return;
    const buttons = [...panel.querySelectorAll<HTMLElement>('[data-testid="add-candidate-add"]')];
    const kept = buttons.find((b) => b.closest('li')?.dataset['itemId'] === refocus.itemId);
    (kept ?? buttons[Math.min(refocus.index, buttons.length - 1)] ?? panel).focus();
    setRefocus(null);
  }, [refocus, alternates, groups]);
  const baseId = useId();
  const [tab, setTab] = useState<AddTab>('alternates');
  const [shown, setShown] = useState<Record<AddTab, number>>({
    alternates: ADD_PAGE,
    all: ADD_PAGE,
  });
  const total =
    tab === 'alternates' ? alternates.length : groups.reduce((n, g) => n + g.candidates.length, 0);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    trapTab(event);
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  const tile = (candidate: AddCandidate, index: number) => (
    <CandidateTile
      key={candidate.itemId}
      candidate={candidate}
      index={index}
      onAdd={() => {
        setRefocus({ index, itemId: candidate.itemId });
        onAdd(candidate);
      }}
      onOpen={() => {
        onOpen(tab, index);
      }}
    />
  );

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = event.key === 'ArrowRight' ? 1 : TABS.length - 1;
    const next = TABS[(TABS.indexOf(tab) + step) % TABS.length] ?? tab;
    setTab(next);
    tabRefs.current[next]?.focus();
  };

  const tabButton = (id: AddTab, label: string) => (
    <button
      ref={(el) => {
        tabRefs.current[id] = el;
      }}
      type="button"
      role="tab"
      id={`${baseId}-tab-${id}`}
      tabIndex={tab === id ? 0 : -1}
      aria-selected={tab === id}
      aria-controls={`${baseId}-panel`}
      onClick={() => {
        setTab(id);
      }}
      className={`${TAB} ${tab === id ? 'bg-neutral-900 text-white' : 'border border-neutral-300 hover:bg-neutral-100'}`}
      data-testid={`add-tab-${id}`}
    >
      {label}
    </button>
  );

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/50 sm:items-center"
      onMouseDown={(event) => {
        // Only the dimmed backdrop itself, not the panel or a preview opened from it.
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${baseId}-title`}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="flex max-h-[85dvh] w-full max-w-3xl flex-col gap-3 rounded-t-xl bg-white p-4 sm:rounded-xl"
        data-testid="add-drawer"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id={`${baseId}-title`} className="text-lg font-semibold">
            {t('review.add.title')}{' '}
            <span
              className="text-sm font-normal text-neutral-600"
              aria-live="polite"
              data-testid="add-counter"
              data-count={count}
            >
              {t('review.add.counter', { n: count, max: CAROUSEL_SIZE_MAX })}
            </span>
          </h2>
          <button type="button" onClick={onClose} className={BUTTON} data-testid="add-close">
            {t('review.add.close')}
          </button>
        </div>
        <div
          role="tablist"
          aria-label={t('review.add.tabs')}
          onKeyDown={onTabKeyDown}
          className="flex gap-2"
        >
          {tabButton('alternates', t('review.add.tab.alternates'))}
          {tabButton('all', t('review.add.tab.all'))}
        </div>
        <div
          ref={panelRef}
          role="tabpanel"
          tabIndex={-1}
          id={`${baseId}-panel`}
          aria-labelledby={`${baseId}-tab-${tab}`}
          className="flex min-h-0 flex-col gap-3 overflow-y-auto"
          data-testid="add-panel"
          data-tab={tab}
        >
          {total === 0 && <p className="text-sm text-neutral-600">{t('review.add.empty')}</p>}
          {tab === 'alternates'
            ? total > 0 && (
                <ul className={GRID}>{alternates.slice(0, shown.alternates).map(tile)}</ul>
              )
            : visibleGroups(groups, shown.all).map(({ group, offset, candidates }) => (
                <section
                  key={group.kind === 'chapter' ? group.id : 'excluded'}
                  className="flex flex-col gap-2"
                  data-testid="add-group"
                  data-kind={group.kind}
                >
                  <h3 className="text-sm font-medium">
                    {group.kind === 'chapter' ? group.title : t('review.add.excluded')}
                  </h3>
                  <ul className={GRID}>{candidates.map((c, i) => tile(c, offset + i))}</ul>
                </section>
              ))}
          {total > shown[tab] && (
            <button
              type="button"
              onClick={() => {
                setShown((s) => ({ ...s, [tab]: s[tab] + ADD_PAGE }));
              }}
              className={`${BUTTON} self-center`}
              data-testid="add-more"
            >
              {t('review.photos.more')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
