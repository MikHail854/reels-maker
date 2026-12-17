import type { Look, PlanCaptions, SlideFormat } from '@trip-pack/core';
import {
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { PhotoThumb } from '../components/SlideThumb';
import { Button } from '../components/ui/Button';
import { ToastHost } from '../components/ui/ToastHost';
import { type ToastQueue, useToastQueue } from '../components/ui/toastQueue';
import { CaptionField, type ClipboardWriter } from './CaptionField';
import { CarouselRow, type HandleProps } from './CarouselRow';
import { clearSuspect, confirmSuspects, nextCaptionVariant, setCaptionText } from './edits';
import { FormatSelector } from './FormatSelector';
import type { EntryModel, RowModel } from './layout';
import { dropIndex, type ListGeometry, moved } from './reorder';
import { type CarouselSaveDeps, type RowSaveState, useCarouselSave } from './useCarouselSave';
import { useStripEdits } from './useStripEdits';

/** The carousel is being saved: running or ready to share (prd 3.22.13.4: no strip edits). */
function isSaving(state: RowSaveState): boolean {
  return state.kind === 'running' || state.kind === 'ready';
}

/** Suspects of one chapter of the group (prd 3.11.6). */
export type ChapterSuspects = { readonly chapterId: string; readonly ids: ReadonlyArray<string> };

type GroupViewProps = {
  readonly entry: EntryModel;
  readonly look: Look;
  readonly format: SlideFormat;
  /** Captions of the plan (prd 3.22.8); `null` while loading or unavailable (no caption rows). */
  readonly captions: PlanCaptions | null;
  readonly suspects: ReadonlyArray<ChapterSuspects>;
  readonly editingKey: string | null;
  readonly showFormat?: boolean;
  /**
   * Toast queue shared by all shown groups (the owner renders its `ToastHost`), so their toasts do
   * not cover each other; without it the group shows its own toast.
   */
  readonly toasts?: ToastQueue;
  readonly onRemix?: (row: RowModel) => string;
  readonly onEdit: (key: string | null) => void;
  readonly renderEditor: (row: RowModel) => ReactNode;
  readonly onOpenSlide: (key: string, index: number) => void;
  readonly onOpenSuspect: (chapterId: string, index: number) => void;
  readonly onAdd: (key: string) => void;
  /** Replaces the per-carousel save's browser dependencies (tests only). */
  readonly saveDeps?: Partial<CarouselSaveDeps>;
  /** Replaces the clipboard writer of the caption rows (tests only). */
  readonly copyCaption?: ClipboardWriter;
  /**
   * Moves a carousel within the group (prd 3.22.6.6); `toIndex` null = a drop outside the group
   * (refused).
   */
  readonly onMove: (key: string, toIndex: number | null) => void;
};

type Drag = {
  readonly key: string;
  readonly from: number;
  readonly over: number | null;
  readonly geometry: ListGeometry;
  readonly scrollY: number;
};

/**
 * Measures the list at drag start: its box and the centre of each row, in `rows` order. Rows are
 * looked up by key, so the midpoints follow the visual positions even if a CSS `order` is set.
 */
function measure(list: HTMLOListElement, rows: ReadonlyArray<RowModel>): ListGeometry {
  const rect = list.getBoundingClientRect();
  return {
    left: rect.left,
    right: rect.right,
    top: rect.top,
    bottom: rect.bottom,
    midpoints: rows.map((row) => {
      const el = list.querySelector(`:scope > [data-key="${CSS.escape(row.key)}"]`);
      const r = el?.getBoundingClientRect();
      return r === undefined ? rect.top : r.top + r.height / 2;
    }),
  };
}

/**
 * Pointer drag (no library) and Alt+↑/↓ of the carousel handles within one group (prd 3.22.6.6).
 * While dragging the rows keep their DOM order (the handle holds the pointer capture) and preview
 * the new order with CSS `order`; outside the list the drop is refused. After a keyboard move the
 * focus is put back on the moved row's handle (a guard: a re-inserted or remounted row would lose it).
 */
function useRowDrag(rows: ReadonlyArray<RowModel>, onMove: GroupViewProps['onMove']) {
  const listRef = useRef<HTMLOListElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const refocusKey = useRef<string | null>(null);
  const [drag, setDragState] = useState<Drag | null>(null);

  const setDrag = (next: Drag | null): void => {
    dragRef.current = next;
    setDragState(next);
  };

  useLayoutEffect(() => {
    const key = refocusKey.current;
    if (key === null) return;
    refocusKey.current = null;
    listRef.current
      ?.querySelector<HTMLElement>(
        `:scope > [data-key="${CSS.escape(key)}"] [data-testid="row-handle"]`,
      )
      ?.focus();
  });

  const over = (event: PointerEvent<HTMLButtonElement>, d: Drag): number | null =>
    dropIndex(d.geometry, d.from, event.clientX, event.clientY + (window.scrollY - d.scrollY));

  /** The current drag when it belongs to `key`. */
  const current = (key: string): Drag | null => {
    const d = dragRef.current;
    return d !== null && d.key === key ? d : null;
  };

  const handleFor = (row: RowModel, index: number): HandleProps => ({
    onPointerDown: (event) => {
      const list = listRef.current;
      if (event.button !== 0 || list === null) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      setDrag({
        key: row.key,
        from: index,
        over: index,
        geometry: measure(list, rows),
        scrollY: window.scrollY,
      });
    },
    onPointerMove: (event) => {
      const d = current(row.key);
      if (d === null) return;
      const next = over(event, d);
      if (next !== d.over) setDrag({ ...d, over: next });
    },
    onPointerUp: (event) => {
      const d = current(row.key);
      if (d === null) return;
      const target = over(event, d);
      setDrag(null);
      if (target !== d.from) onMove(row.key, target);
    },
    onPointerCancel: () => {
      if (dragRef.current !== null) setDrag(null);
    },
    onLostPointerCapture: () => {
      if (dragRef.current !== null) setDrag(null);
    },
    onKeyDown: (event) => {
      if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
      event.preventDefault();
      const to = index + (event.key === 'ArrowUp' ? -1 : 1);
      if (to < 0 || to >= rows.length) return;
      refocusKey.current = row.key;
      onMove(row.key, to);
    },
  });

  /** Visual position of each row key while dragging (preview of the drop). */
  const order =
    drag === null
      ? null
      : new Map(moved(rows, drag.from, drag.over ?? drag.from).map((r, i) => [r.key, i]));
  return { listRef, drag, order, handleFor };
}

function SuspectsSection({
  suspects,
  onOpen,
}: {
  suspects: ReadonlyArray<ChapterSuspects>;
  onOpen: (chapterId: string, index: number) => void;
}) {
  const setOverrides = useApp((s) => s.setOverrides);
  const all = suspects.flatMap((s) => s.ids);
  if (all.length === 0) return null;
  return (
    <section
      className="flex flex-col gap-3 rounded-card border border-line bg-note p-4"
      data-testid="suspects"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[15px] font-medium">{t('review.suspects.group', { n: all.length })}</h2>
        <Button
          size="sm"
          onClick={() => {
            setOverrides((o) => confirmSuspects(o, all));
          }}
          data-testid="suspects-confirm-all"
        >
          {t('review.suspects.confirmAll')}
        </Button>
      </div>
      <p className="text-xs text-soft">{t('review.suspects.hint')}</p>
      <ul className="flex flex-wrap gap-3">
        {suspects.flatMap(({ chapterId, ids }) =>
          ids.map((id, index) => (
            <li
              key={id}
              className="flex w-28 flex-col gap-1.5"
              data-testid="suspect"
              data-item-id={id}
            >
              <PhotoThumb
                itemId={id}
                label={t('review.photo.open', { n: index + 1 })}
                onOpen={() => {
                  onOpen(chapterId, index);
                }}
              />
              <Button
                size="sm"
                aria-label={t('review.suspects.confirm')}
                title={t('review.suspects.confirm')}
                onClick={() => {
                  setOverrides((o) => confirmSuspects(o, [id]));
                }}
                data-testid="suspect-confirm"
              >
                {t('review.suspects.exclude')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setOverrides((o) => clearSuspect(o, id));
                }}
                data-testid="suspect-keep"
              >
                {t('review.suspects.keep')}
              </Button>
            </li>
          )),
        )}
      </ul>
    </section>
  );
}

/** Caption row of one carousel (prd 3.22.8.1); the edits go through the override builders. */
function RowCaption({
  rowKey,
  title,
  captions,
  onNotice,
  copy,
}: {
  rowKey: string;
  title: string;
  captions: PlanCaptions | null;
  onNotice: (message: string) => void;
  copy: ClipboardWriter | undefined;
}) {
  const setOverrides = useApp((s) => s.setOverrides);
  const onCommit = useCallback(
    (text: string) => {
      setOverrides((o) => setCaptionText(o, rowKey, text));
    },
    [setOverrides, rowKey],
  );
  const caption = captions?.byKey.get(rowKey);
  if (caption === undefined) return null;
  return (
    <CaptionField
      title={title}
      text={caption.text}
      edited={caption.edited}
      onCommit={onCommit}
      onOtherVariant={() => {
        setOverrides((o) => nextCaptionVariant(o, rowKey));
      }}
      onNotice={onNotice}
      {...(copy === undefined ? {} : { copy })}
    />
  );
}

/**
 * Main area of the review (prd 3.22.6.4): the selected entry's label and title, the «Формат»
 * selector (prd 3.22.3), then its carousels in publication order — or «Мало хороших кадров для
 * карусели» and the day's photo count when it has none (prd 3.22.6.3) — and the day's suspects
 * (prd 3.11.6). Each row saves on its own (prd 3.22.7.1); the group owns the save, so leaving the
 * group (this view is keyed by it) stops a running save and releases slides prepared for sharing.
 * Every carousel, the summary and «Не сохраняется» ones included, has its caption row (prd 3.22.8).
 * Strip tiles are removed («×» + «Вернуть») and reordered in place (prd 3.22.13.3–4).
 */
export function GroupView(props: GroupViewProps) {
  const { entry, look, format, editingKey, onEdit } = props;
  const reorderable = entry.kind === 'day';
  const { listRef, drag, order, handleFor } = useRowDrag(entry.rows, props.onMove);
  const save = useCarouselSave(props.saveDeps);
  /** One toast for the caption rows («Скопировано», prd 3.22.8) and the save outcomes, queued. */
  const ownToasts = useToastQueue();
  const toasts = props.toasts ?? ownToasts;
  const { notice: saveNotice, clearNotice } = save;
  const { push: pushToast } = toasts;
  const { editFor } = useStripEdits(toasts, (key) => isSaving(save.stateOf(key)));
  useEffect(() => {
    if (saveNotice === null) return;
    pushToast(saveNotice);
    clearNotice();
  }, [saveNotice, clearNotice, pushToast]);
  return (
    <div className="flex flex-col gap-6" data-testid="group-view" data-key={entry.key}>
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          {entry.label !== null && (
            <p
              className="text-xs font-medium tracking-[.06em] text-muted uppercase"
              data-testid="group-label"
            >
              {entry.label}
            </p>
          )}
          <h1
            className="text-2xl font-semibold tracking-[-0.02em] lg:text-[28px]"
            data-testid="group-title"
          >
            {entry.title}
          </h1>
        </div>
        {props.showFormat !== false && <FormatSelector />}
      </div>
      {entry.rows.length === 0 ? (
        <div className="flex flex-col gap-1" data-testid="group-empty">
          <p className="text-[15px]">{t('review.group.empty')}</p>
          <p className="text-[13px] text-soft">
            {t('review.group.photos', { n: entry.photoCount })}
          </p>
        </div>
      ) : (
        <ol ref={listRef} className="flex flex-col gap-7" data-testid="carousel-rows">
          {entry.rows.map((row, index) => {
            const shownIndex = order?.get(row.key);
            const saveState = save.stateOf(row.key);
            // prd 3.22.13.4: no strip edits while this carousel is being saved
            const saving = isSaving(saveState);
            const dragState =
              drag === null || drag.key !== row.key
                ? {}
                : { drag: drag.over === null ? ('refused' as const) : ('active' as const) };
            return (
              <CarouselRow
                key={row.key}
                row={row}
                look={look}
                format={format}
                {...(reorderable ? { handle: handleFor(row, index) } : {})}
                {...dragState}
                {...(shownIndex === undefined ? {} : { order: shownIndex })}
                {...(!saving && props.onRemix
                  ? { onRemix: () => pushToast(props.onRemix!(row)) }
                  : {})}
                editing={editingKey === row.key}
                editor={editingKey === row.key ? props.renderEditor(row) : null}
                onEdit={() => {
                  onEdit(editingKey === row.key ? null : row.key);
                }}
                {...(saving ? {} : { stripEdit: editFor(row) })}
                save={{
                  state: saveState,
                  blocked: save.busy,
                  onSave: () => {
                    save.start(row.key);
                  },
                  onShare: save.share,
                  onAgain: save.downloadAgain,
                  onCancel: save.cancel,
                }}
                onOpenSlide={(i) => {
                  props.onOpenSlide(row.key, i);
                }}
                onAdd={() => {
                  props.onAdd(row.key);
                }}
                caption={
                  <RowCaption
                    rowKey={row.key}
                    title={row.title}
                    captions={props.captions}
                    onNotice={pushToast}
                    copy={props.copyCaption}
                  />
                }
              />
            );
          })}
        </ol>
      )}
      <SuspectsSection suspects={props.suspects} onOpen={props.onOpenSuspect} />
      {props.toasts === undefined && <ToastHost toasts={toasts} />}
    </div>
  );
}
