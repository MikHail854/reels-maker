import type { Look, SlideFormat } from '@trip-pack/core';
import { type KeyboardEvent, type PointerEvent, type ReactNode, useId } from 'react';

import { errorIdText, errorText, t, tPlural } from '../app/i18n/ru';
import { Button } from '../components/ui/Button';
import { IconButton } from '../components/ui/IconButton';
import { DownloadIcon, GripIcon } from '../components/ui/icons';
import { ProgressBar } from '../components/ui/ProgressBar';
import { FOCUS_RING } from '../components/ui/styles';
import type { RowModel } from './layout';
import { Strip, type StripEdit } from './Strip';
import type { RowSaveState } from './useCarouselSave';

/** Pointer / keyboard handlers of the drag handle (prd 3.22.6.6). */
export type HandleProps = {
  readonly onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void;
  readonly onPointerMove: (event: PointerEvent<HTMLButtonElement>) => void;
  readonly onPointerUp: (event: PointerEvent<HTMLButtonElement>) => void;
  readonly onPointerCancel: () => void;
  /** Capture lost without a pointerup (row detached, browser gesture): the drag is cancelled. */
  readonly onLostPointerCapture: () => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
};

type CarouselRowProps = {
  readonly row: RowModel;
  readonly look: Look;
  readonly format: SlideFormat;
  /** Drag handle; absent for the summary (it is not reordered). */
  readonly handle?: HandleProps;
  /** The row is being dragged (dimmed); `refused` while the pointer is outside the group. */
  readonly drag?: 'active' | 'refused';
  /** Visual position (CSS `order`) while a drag previews the new order; the DOM order is kept. */
  readonly order?: number;
  /** The carousel editor while «Изменить» is open; replaces the strip. */
  readonly editor: ReactNode;
  readonly editing: boolean;
  readonly onRemix?: () => void;
  readonly onEdit: () => void;
  /** Per-carousel «Сохранить» (prd 3.22.7.1, prd 3.24.2). */
  readonly save: RowSaveProps;
  readonly onOpenSlide: (index: number) => void;
  readonly onAdd: () => void;
  /**
   * Remove / reorder in the strip (prd 3.22.13.3–4); absent while the carousel is being saved
   * (save running or ready to share).
   */
  readonly stripEdit?: StripEdit;
  /** Caption row slot (prd 3.22.8, T63). */
  readonly caption?: ReactNode;
};

/** Save controls of a row (prd 3.22.7.1, `useCarouselSave`). */
export type RowSaveProps = {
  readonly state: RowSaveState;
  /** Another carousel is being saved: «Сохранить» waits. */
  readonly blocked: boolean;
  readonly onSave: () => void;
  /** Share step 2 «Сохранить в Фото» (a fresh click calls `navigator.share`). */
  readonly onShare: () => void;
  /** «Скачать снова» of the held ZIP (prd 3.24.2.2). */
  readonly onAgain: () => void;
  readonly onCancel: () => void;
};

type RunningState = Extract<RowSaveState, { kind: 'running' }>;

/** Slides rendered / total of a running save (before the first count: 0 of the row's slides). */
function counts(state: RunningState, row: RowModel): { i: number; k: number } {
  return { i: state.progress?.done ?? 0, k: state.progress?.total ?? row.carousel.slides.length };
}

/**
 * Progress text (prd 3.24.3.1): «Скачивание… {i} из {k}» for a download («Скачивание…» before the
 * first count), «Готовим {i} из {k}» for the share path («Готовим…»).
 */
function progressLabel(state: RunningState, row: RowModel): string {
  const zip = state.target === 'zip';
  if (state.progress === null) return t(zip ? 'save.downloading' : 'save.preparing');
  return t(zip ? 'save.row.downloading' : 'save.row.preparing', counts(state, row));
}

/** Header text of a running save; phones show «{i}/{k}» next to the icon for a download. */
function RunningText({ state, row }: { state: RunningState; row: RowModel }) {
  const { i, k } = counts(state, row);
  const full = (
    <span
      className={`px-1 text-[13px] text-soft tabular-nums ${state.target === 'zip' ? 'max-lg:hidden' : ''}`}
      data-testid="row-save-progress"
      data-target={state.target}
      data-done={i}
      data-total={k}
    >
      {progressLabel(state, row)}
    </span>
  );
  if (state.target !== 'zip') return full;
  return (
    <>
      {full}
      <span
        className="inline-flex items-center gap-1 px-1 text-[13px] text-soft tabular-nums lg:hidden"
        data-testid="row-save-progress-short"
      >
        <DownloadIcon />
        {t('save.row.count', { i, k })}
      </span>
    </>
  );
}

/**
 * «Сохранить» (text button from 1024 px, icon on phones); while saving the progress text
 * (prd 3.24.3.1) and «Отменить»; once the slides are ready to share, «Сохранить в Фото»
 * (prd 3.22.7.1). A carousel excluded from saving has no number and cannot be saved (prd 3.22.6.8).
 */
function SaveControls({
  row,
  titleId,
  save,
}: {
  row: RowModel;
  titleId: string;
  save: RowSaveProps;
}) {
  const { state } = save;
  if (state.kind === 'running') {
    return (
      <>
        <RunningText state={state} row={row} />
        <Button size="sm" variant="ghost" onClick={save.onCancel} data-testid="row-save-cancel">
          {t('save.cancel')}
        </Button>
      </>
    );
  }
  if (state.kind === 'ready') {
    return (
      <Button
        size="sm"
        variant="primary"
        onClick={save.onShare}
        aria-describedby={titleId}
        data-testid="row-share"
      >
        {t('save.row.share')}
      </Button>
    );
  }
  const disabled = row.number === null || save.blocked;
  return (
    <>
      <Button
        size="sm"
        onClick={save.onSave}
        disabled={disabled}
        aria-describedby={titleId}
        className="max-lg:hidden"
        data-testid="row-save"
      >
        <DownloadIcon />
        {t('review.row.save')}
      </Button>
      <IconButton
        label={t('review.row.saveLabel', { title: row.title })}
        icon={<DownloadIcon />}
        onClick={save.onSave}
        disabled={disabled}
        className="lg:hidden"
        data-testid="row-save-icon"
      />
    </>
  );
}

/**
 * Under the header (prd 3.24.3.1, 3.24.2.2): the 4 px progress bar while saving, «Скачать снова»
 * while the downloaded ZIP is held; plus a polite announcement of the start only (the per-slide
 * counts are not announced, prd 3.24.3.3).
 */
function SaveStatus({
  row,
  titleId,
  save,
}: {
  row: RowModel;
  titleId: string;
  save: RowSaveProps;
}) {
  const { state } = save;
  const running = state.kind === 'running' ? state : null;
  const zip = running?.target === 'zip';
  return (
    <>
      <span className="sr-only" aria-live="polite" data-testid="row-save-announce">
        {running === null ? '' : t(zip ? 'save.downloading' : 'save.preparing')}
      </span>
      {running !== null && (
        <ProgressBar
          value={counts(running, row).i}
          max={counts(running, row).k}
          label={t(zip ? 'save.downloadLabel' : 'save.progressLabel')}
          className="-mt-2"
          testId="row-save-bar"
        />
      )}
      {state.kind === 'downloaded' && (
        <Button
          size="sm"
          variant="ghost"
          onClick={save.onAgain}
          aria-describedby={titleId}
          className="-mt-2 self-start underline underline-offset-2"
          data-testid="row-save-again"
        >
          {t('save.row.again')}
        </Button>
      )}
    </>
  );
}

/** Why the last save of the row failed (prd 3.22.11: `E_EXPORT_FAILED` with its reason). */
function SaveError({ state }: { state: RowSaveState }) {
  if (state.kind !== 'failed') return null;
  const id = errorIdText(state.error);
  return (
    <p
      role="alert"
      className="rounded-ctl bg-note px-3 py-2 text-[13px]"
      data-testid="row-save-error"
      data-code={state.error.code}
    >
      {errorText(state.error)}
      {id !== null && <span className="ml-2 text-xs text-muted">{id}</span>}
    </p>
  );
}

/**
 * One carousel of the selected group (prd 3.22.6.4): drag handle (prd 3.22.6.6), publication number
 * (or «Не сохраняется», dimmed, prd 3.22.6.8), short title and the slide count, «Изменить» and
 * «Сохранить» (prd 3.22.7.1); the strip of slide previews at the format aspect with the dashed «Добавить фото»
 * tile (hidden at 20 slides, prd 3.19.3); the caption slot (prd 3.22.8).
 */
export function CarouselRow({
  row,
  look,
  format,
  handle,
  drag,
  order,
  editor,
  editing,
  onRemix,
  onEdit,
  save,
  onOpenSlide,
  onAdd,
  stripEdit,
  caption,
}: CarouselRowProps) {
  const titleId = useId();
  const hintId = useId();
  const k = row.carousel.slides.length;
  const dim = row.excluded ? 'opacity-50' : '';
  const dragLook =
    drag === 'active' ? 'opacity-70' : drag === 'refused' ? 'opacity-40 grayscale' : '';
  return (
    <li
      className={`flex flex-col gap-3 ${dragLook}`}
      style={order === undefined ? undefined : { order }}
      data-testid="carousel-row"
      data-key={row.key}
      data-number={row.number ?? ''}
      data-excluded={row.excluded}
    >
      <div className="flex min-h-11 items-center gap-2">
        {handle !== undefined && (
          <button
            type="button"
            aria-label={t('review.row.handle')}
            aria-describedby={`${titleId} ${hintId}`}
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            title={t('review.row.handleHint')}
            className={`-ml-2 flex h-11 w-8 shrink-0 cursor-grab touch-none items-center justify-center rounded-ctl text-muted hover:text-ink active:cursor-grabbing ${FOCUS_RING}`}
            data-testid="row-handle"
            {...handle}
          >
            <GripIcon />
          </button>
        )}
        {handle !== undefined && (
          <span id={hintId} className="sr-only">
            {t('review.row.handleHint')}
          </span>
        )}
        {row.number === null ? (
          <span className="shrink-0 text-xs text-muted" data-testid="row-not-saved">
            {t('review.row.notSaved')}
          </span>
        ) : (
          <span
            className="inline-flex h-[22px] min-w-[22px] shrink-0 items-center justify-center rounded-md bg-seg px-1 text-xs font-medium text-soft tabular-nums"
            aria-label={t('review.row.number', { n: row.number })}
            data-testid="row-number"
          >
            {row.number}
          </span>
        )}
        <h3 className={`min-w-0 flex-1 truncate text-[15px] font-medium ${dim}`}>
          <span id={titleId} data-testid="row-title">
            {row.title}
          </span>
          <span className="font-normal text-muted">
            <span className="max-lg:hidden"> · {tPlural('review.row.slides', k)}</span>
            <span className="lg:hidden"> · {k}</span>
          </span>
        </h3>
        <div className="flex shrink-0 items-center gap-1 lg:gap-2">
          {onRemix && (
            <Button
              size="sm"
              aria-label={'Пересобрать · ' + row.title}
              title="Пересобрать"
              onClick={onRemix}
            >
              <span aria-hidden="true">↻</span>
              <span className="hidden xl:inline">Пересобрать</span>
            </Button>
          )}
          <Button
            size="sm"
            aria-expanded={editing}
            aria-describedby={titleId}
            onClick={onEdit}
            className="max-lg:border-transparent max-lg:bg-transparent"
            data-testid="row-edit"
          >
            {t(editing ? 'review.row.done' : 'review.row.edit')}
          </Button>
          <SaveControls row={row} titleId={titleId} save={save} />
        </div>
      </div>
      <SaveStatus row={row} titleId={titleId} save={save} />
      <SaveError state={save.state} />
      {editing ? (
        editor
      ) : (
        <div className={dim}>
          <Strip
            row={row}
            look={look}
            format={format}
            onOpenSlide={onOpenSlide}
            onAdd={onAdd}
            edit={stripEdit ?? null}
          />
        </div>
      )}
      {caption}
    </li>
  );
}
