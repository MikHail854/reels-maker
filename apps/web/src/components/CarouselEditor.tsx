import { CAROUSEL_SIZE_MAX, type Carousel, isEnhanceEnabled, type Look } from '@trip-pack/core';
import { type DragEvent, useId, useState } from 'react';

import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { visibleCoverOptions } from '../review/coverOptions';
import {
  type CarouselKey,
  moveSlide,
  removeSlide,
  setCover,
  setItemEnhance,
  setSlideMode,
} from '../review/edits';
import { SlideThumb } from './SlideThumb';
import { FEATURES } from '../app/features';

const ICON_BUTTON =
  'flex h-8 min-w-8 items-center justify-center rounded border border-neutral-300 px-1 text-sm hover:bg-neutral-100 disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600';

type CarouselEditorProps = {
  readonly carouselKey: CarouselKey;
  readonly carousel: Carousel;
  readonly look: Look;
  /** Opens the full-screen preview over the slides at `index`. */
  readonly onOpenSlide: (index: number) => void;
  /** Opens the alternates drawer to replace slide `itemId`. */
  readonly onReplace: (itemId: string) => void;
  /** Opens the «Добавить фото» picker (prd 3.19.3). */
  readonly onAdd: () => void;
  /** «До/после» of the carousel is held: slides show the identity colour (prd 3.20.7). */
  readonly before?: boolean;
};

/**
 * Carousel editor (prd 3.11.2): a swipeable row of slides rendered like the export (prd 3.11.1);
 * above it, the «Другие варианты обложки» row (prd 3.16.7: one tap = the same override as ★,
 * hidden when empty); per slide: move left/right (keyboard alternative to drag), set cover,
 * crop/fit, replace from the alternates, remove. Slides can also be reordered by drag and drop (pointer devices).
 * Below the row, «Добавить фото» opens the picker (prd 3.19.3; hidden at `CAROUSEL_SIZE_MAX` = 20).
 * Each slide also has the photo switch «Улучшение: вкл/выкл» (prd 3.20.5, 3.20.7).
 */
export function CarouselEditor({
  carouselKey,
  carousel,
  look,
  onOpenSlide,
  onReplace,
  onAdd,
  before = false,
}: CarouselEditorProps) {
  const setOverrides = useApp((s) => s.setOverrides);
  const enhance = useApp((s) => s.overrides.enhance);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const order = carousel.slides.map((s) => s.itemId);
  const total = order.length;
  const coverOptions = visibleCoverOptions(carousel);
  const coverOptionsLabelId = useId();

  const move = (from: number, to: number): void => {
    setOverrides((o) => moveSlide(o, carouselKey, order, from, to));
  };

  const onDrop = (event: DragEvent<HTMLLIElement>, to: number): void => {
    event.preventDefault();
    if (dragFrom !== null) move(dragFrom, to);
    setDragFrom(null);
  };

  const makeCover = (itemId: string): void => {
    setOverrides((o) => setCover(o, carouselKey, order, itemId));
  };

  return (
    <div className="flex flex-col gap-1">
      {coverOptions.length > 0 && (
        <div
          role="group"
          aria-labelledby={coverOptionsLabelId}
          className="flex flex-col gap-1"
          data-testid="cover-options"
        >
          <p id={coverOptionsLabelId} className="text-xs text-neutral-600">
            {t('review.coverOptions')}
          </p>
          <ul className="flex gap-2 overflow-x-auto pb-1">
            {coverOptions.map(({ itemId, index }) => {
              const slide = carousel.slides[index];
              if (slide === undefined) return null;
              return (
                <li
                  key={itemId}
                  className="w-13 shrink-0"
                  data-testid="cover-option"
                  data-item-id={itemId}
                >
                  <SlideThumb
                    slide={slide}
                    look={look}
                    label={t('review.coverOption', { n: index + 1 })}
                    onOpen={() => {
                      makeCover(itemId);
                    }}
                    testId="cover-option-set"
                    canvasTestId="cover-option-canvas"
                    before={before}
                  />
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <ol
        className="flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2"
        aria-label={t('review.carousel', { n: total })}
        data-testid="carousel"
        data-count={total}
      >
        {carousel.slides.map((slide, index) => {
          const fit = slide.mode === 'fit';
          const enhanced = isEnhanceEnabled(enhance, carouselKey, slide.itemId); // prd 3.20.5
          return (
            <li
              key={slide.itemId}
              draggable
              onDragStart={() => {
                setDragFrom(index);
              }}
              onDragOver={(e) => {
                e.preventDefault();
              }}
              onDrop={(e) => {
                onDrop(e, index);
              }}
              onDragEnd={() => {
                setDragFrom(null);
              }}
              className={`flex w-36 shrink-0 snap-start flex-col gap-1 sm:w-44 ${dragFrom === index ? 'opacity-50' : ''}`}
              data-testid="slide"
              data-item-id={slide.itemId}
              data-mode={slide.mode}
            >
              <div className="relative">
                <SlideThumb
                  slide={slide}
                  look={look}
                  label={t('review.slide', { n: index + 1, total })}
                  onOpen={() => {
                    onOpenSlide(index);
                  }}
                  before={before}
                />
                {index === 0 && (
                  <span
                    className="absolute top-1 left-1 rounded bg-neutral-900/80 px-1.5 py-0.5 text-xs text-white"
                    data-testid="slide-cover-badge"
                  >
                    {t('review.cover')}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-3 gap-1">
                <button
                  type="button"
                  className={ICON_BUTTON}
                  disabled={index === 0}
                  onClick={() => {
                    move(index, index - 1);
                  }}
                  aria-label={t('review.slide.left')}
                  title={t('review.slide.left')}
                  data-testid="slide-left"
                >
                  ←
                </button>
                <button
                  type="button"
                  className={ICON_BUTTON}
                  disabled={index === total - 1}
                  onClick={() => {
                    move(index, index + 1);
                  }}
                  aria-label={t('review.slide.right')}
                  title={t('review.slide.right')}
                  data-testid="slide-right"
                >
                  →
                </button>
                <button
                  type="button"
                  className={ICON_BUTTON}
                  disabled={index === 0}
                  onClick={() => {
                    makeCover(slide.itemId);
                  }}
                  aria-label={t('review.slide.setCover')}
                  title={t('review.slide.setCover')}
                  data-testid="slide-cover"
                >
                  ★
                </button>
                <button
                  type="button"
                  className={ICON_BUTTON}
                  aria-pressed={fit}
                  onClick={() => {
                    setOverrides((o) =>
                      setSlideMode(o, carouselKey, slide.itemId, fit ? 'crop' : 'fit'),
                    );
                  }}
                  aria-label={t('review.slide.fit')}
                  title={t('review.slide.fit')}
                  data-testid="slide-mode"
                >
                  {fit ? '▣' : '⛶'}
                </button>
                <button
                  type="button"
                  className={ICON_BUTTON}
                  onClick={() => {
                    onReplace(slide.itemId);
                  }}
                  aria-label={t('review.slide.replace')}
                  title={t('review.slide.replace')}
                  data-testid="slide-replace"
                >
                  ⇄
                </button>
                <button
                  type="button"
                  className={ICON_BUTTON}
                  disabled={total <= 1}
                  onClick={() => {
                    setOverrides((o) => removeSlide(o, carouselKey, order, slide.itemId));
                  }}
                  aria-label={t('review.slide.remove')}
                  title={t('review.slide.remove')}
                  data-testid="slide-remove"
                >
                  ✕
                </button>
                {FEATURES.autoEnhance && (
                  <button
                    type="button"
                    className={`${ICON_BUTTON} col-span-3 text-xs`}
                    onClick={() => {
                      setOverrides((o) => setItemEnhance(o, carouselKey, slide.itemId, !enhanced));
                    }}
                    aria-pressed={enhanced}
                    data-testid="slide-enhance"
                    data-on={enhanced}
                  >
                    {t(enhanced ? 'review.enhance.itemOn' : 'review.enhance.itemOff')}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {total < CAROUSEL_SIZE_MAX && (
        <button
          type="button"
          onClick={onAdd}
          className="self-start rounded-md border border-neutral-300 px-3 py-1.5 text-sm font-medium hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          data-testid="carousel-add"
        >
          {t('review.add.open')}
        </button>
      )}
      <p className="text-xs text-neutral-500">{t('review.dragHint')}</p>
    </div>
  );
}
