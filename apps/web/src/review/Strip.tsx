import { CAROUSEL_SIZE_MAX, type Look, type SlideFormat } from '@trip-pack/core';
import { type CSSProperties, useId } from 'react';

import { t } from '../app/i18n/ru';
import { SlideThumb } from '../components/SlideThumb';
import { CloseIcon, PlusIcon } from '../components/ui/icons';
import { FOCUS_RING } from '../components/ui/styles';
import type { RowModel } from './layout';
import { focusAfterRemoval, previewShift } from './stripDrop';
import { tileAspect } from './tiles';
import { type StripDragView, useStripDrag } from './useStripDrag';

/** Tile column: 128 px on phones, 160 px from 1024 px (prd 3.22.13.2). */
export const TILE = 'w-32 shrink-0 lg:w-40';

/**
 * «×» of a tile (prd 3.22.13.3): a 24 px circle on a dark translucent backdrop in a 32 px hit
 * area; always visible on coarse pointers, on fine pointers on hover and keyboard focus within the
 * tile.
 */
const REMOVE_BUTTON = `absolute top-0 right-0 flex size-8 items-center justify-center rounded-full opacity-0 transition-opacity group-hover/tile:opacity-100 group-focus-within/tile:opacity-100 pointer-coarse:opacity-100 ${FOCUS_RING}`;

/** Edits of the strip (prd 3.22.13.3–4); absent while the carousel is being saved. */
export type StripEdit = {
  /** Moves the slide at `from` to index `to` (`moveSlide`; index 0 = the cover). */
  readonly onMove: (from: number, to: number) => void;
  /**
   * Removes a slide (`removeSlide`; it becomes an alternate) and offers «Вернуть»; false when
   * nothing was removed.
   */
  readonly onRemove: (itemId: string) => boolean;
};

type StripProps = {
  readonly row: RowModel;
  readonly look: Look;
  readonly format: SlideFormat;
  readonly onOpenSlide: (index: number) => void;
  readonly onAdd: () => void;
  readonly edit: StripEdit | null;
};

/** Transform of tile `index` while a drag previews its drop (prd 3.22.13.4). */
function dragLook(
  view: StripDragView | null,
  index: number,
): { className: string; style?: CSSProperties } {
  if (view === null) return { className: '' };
  if (index === view.from) {
    return {
      className: 'z-10 opacity-60',
      style: { transform: `translateX(${String(view.dx)}px)` },
    };
  }
  const shift = previewShift(index, view.from, view.over, view.stepPx);
  return {
    className: 'transition-transform duration-150',
    style: { transform: `translateX(${String(shift)}px)` },
  };
}

/**
 * The strip of slide previews of a carousel row (prd 3.22.6.4) with the dashed «Добавить фото»
 * tile (hidden at 20 slides, prd 3.19.3). Each tile has «×» (hidden at 1 slide, prd 3.22.13.3)
 * and is reordered by drag or Alt+←/→ (prd 3.22.13.4); the «Добавить фото» tile and «×» are
 * neither drag sources nor targets. A polite live region announces each move.
 */
export function Strip({ row, look, format, onOpenSlide, onAdd, edit }: StripProps) {
  const hintId = useId();
  const slides = row.carousel.slides;
  const itemIds = slides.map((s) => s.itemId);
  const { stripRef, view, announce, tileProps, focusAfterRender } = useStripDrag({
    itemIds,
    enabled: edit !== null,
    onMove: (from, to) => {
      edit?.onMove(from, to);
    },
  });
  return (
    <>
      <ol
        ref={stripRef}
        className={`-mx-4 flex items-start gap-2 overflow-x-auto px-4 pb-1 lg:mx-0 lg:px-0 ${view === null ? '' : 'cursor-grabbing'}`}
        aria-label={t('review.carousel', { n: slides.length })}
        data-testid="row-strip"
        data-count={slides.length}
        data-dragging={view !== null}
      >
        {slides.map((slide, index) => {
          const drag = dragLook(view, index);
          return (
            <li
              key={slide.itemId}
              className={`group/tile relative ${TILE} select-none [-webkit-touch-callout:none] ${drag.className}`}
              style={drag.style}
              data-testid="row-slide"
              data-item-id={slide.itemId}
              {...(edit === null ? {} : tileProps(index))}
            >
              <SlideThumb
                slide={slide}
                look={look}
                format={format}
                label={t('review.slide', { n: index + 1, total: slides.length })}
                onOpen={() => {
                  onOpenSlide(index);
                }}
                {...(edit === null
                  ? {}
                  : { describedBy: hintId, keyShortcuts: 'Alt+ArrowLeft Alt+ArrowRight' })}
              />
              {edit !== null && slides.length > 1 && (
                <button
                  type="button"
                  aria-label={t('review.strip.remove', { n: index + 1 })}
                  title={t('review.strip.remove', { n: index + 1 })}
                  className={REMOVE_BUTTON}
                  onClick={() => {
                    const next = focusAfterRemoval(itemIds, slide.itemId);
                    if (edit.onRemove(slide.itemId)) focusAfterRender(next);
                  }}
                  data-testid="row-slide-remove"
                  data-no-drag="" // NO_DRAG_ATTR: never a drag source
                >
                  <span
                    // Literal colours: the dark theme remaps `white`/`black` for legacy screens
                    // (index.css), which turned the glyph near-black on grey (owner 2026-12-10).
                    className="flex size-6 items-center justify-center rounded-full bg-[#000]/70 text-[#fff] shadow-[0_0_0_1px_rgb(255_255_255/0.35)] [&_svg]:size-3.5 [&_svg]:stroke-[2.5]"
                    aria-hidden="true"
                  >
                    <CloseIcon />
                  </span>
                </button>
              )}
            </li>
          );
        })}
        {slides.length < CAROUSEL_SIZE_MAX && (
          <li className={TILE}>
            <button
              type="button"
              onClick={onAdd}
              aria-label={t('review.add.open')}
              title={t('review.add.open')}
              style={{ aspectRatio: String(tileAspect(format)) }}
              className={`flex w-full items-center justify-center rounded-ctl border border-dashed border-dash text-muted transition-colors hover:bg-sel hover:text-ink ${FOCUS_RING}`}
              data-testid="row-add"
            >
              <PlusIcon />
            </button>
          </li>
        )}
      </ol>
      {edit !== null && (
        <span id={hintId} className="sr-only">
          {t('review.strip.moveHint')}
        </span>
      )}
      <p className="sr-only" aria-live="polite" data-testid="strip-announce">
        {announce}
      </p>
    </>
  );
}
