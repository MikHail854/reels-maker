import {
  CAROUSEL_SIZE_MAX,
  type Carousel,
  isEnhanceEnabled,
  type Look,
  type SlideFormat,
} from '@trip-pack/core';
import { type DragEvent, useId, useState } from 'react';

import { FEATURES } from '../app/features';
import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { visibleCoverOptions } from '../review/coverOptions';
import { EnhanceToolbar } from '../review/EnhanceToolbar';
import {
  carouselEnhanceOn,
  type CarouselKey,
  moveSlide,
  removeSlide,
  setCarouselEnhance,
  setCover,
  setExcludedFromExport,
  setItemEnhance,
  setSlideMode,
  setTitle,
} from '../review/edits';
import { HoldButton } from './HoldButton';
import { SlideThumb } from './SlideThumb';
import { Button } from './ui/Button';
import { buttonClass, FOCUS_RING } from './ui/styles';

const ICON_BUTTON = `flex h-11 min-w-8 items-center justify-center rounded-ctl border border-btn-line bg-btn px-1 text-sm text-btn-fg transition-colors hover:bg-sel disabled:cursor-not-allowed disabled:opacity-30 sm:h-8 ${FOCUS_RING}`;

type CarouselEditorProps = {
  readonly carouselKey: CarouselKey;
  readonly carousel: Carousel;
  readonly look: Look;
  /** Slide format of the plan (prd 3.22.3): tiles, and no crop/fit toggle for `original`. */
  readonly format: SlideFormat;
  /** Current title (renamable, prd 3.11.2). */
  readonly title: string;
  /** «Не сохранять» is on (prd 3.22.6.8). */
  readonly excludedFromExport: boolean;
  /** Opens the full-screen preview over the slides at `index`. */
  readonly onOpenSlide: (index: number) => void;
  /** Opens the alternates drawer to replace slide `itemId`. */
  readonly onReplace: (itemId: string) => void;
  /** Opens the «Добавить фото» picker (prd 3.19.3). */
  readonly onAdd: () => void;
};

/**
 * Parked carousel enhance controls (prd 3.20.7, shown only with `FEATURES.autoEnhance`): the
 * switch «Улучшение» (prd 3.20.5, clears the photo switches of its slides) and the hold button
 * «До/после» (not persisted).
 */
function EnhanceControls({
  carouselKey,
  carousel,
  onBefore,
}: {
  carouselKey: CarouselKey;
  carousel: Carousel;
  onBefore: (held: boolean) => void;
}) {
  const setOverrides = useApp((s) => s.setOverrides);
  const on = useApp((s) => carouselEnhanceOn(s.overrides, carouselKey));
  const id = useId();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="checkbox"
          role="switch"
          checked={on}
          onChange={(e) => {
            const enabled = e.target.checked;
            const order = carousel.slides.map((s) => s.itemId);
            setOverrides((o) => setCarouselEnhance(o, carouselKey, order, enabled));
          }}
          className="h-4 w-4 accent-ink"
          data-testid="carousel-enhance"
        />
        <label htmlFor={id} className="text-sm">
          {t('review.enhance.carousel')}
        </label>
      </div>
      <HoldButton
        label={t('review.enhance.beforeAfter')}
        hint={t('review.enhance.beforeAfterHint')}
        onHold={onBefore}
        className={`${buttonClass('secondary', 'sm')} aria-pressed:bg-sel`}
        testId="carousel-before-after"
      />
    </div>
  );
}

/** Rename field (prd 3.11.2): commits on Enter / blur, Esc reverts, blank = generated title. */
function TitleField({ carouselKey, title }: { carouselKey: CarouselKey; title: string }) {
  const setOverrides = useApp((s) => s.setOverrides);
  const id = useId();
  const [value, setValue] = useState(title);
  const commit = (): void => {
    if (value.trim() !== title) setOverrides((o) => setTitle(o, carouselKey, value));
  };
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium text-soft">
        {t('review.rename')}
      </label>
      <input
        id={id}
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') setValue(title);
        }}
        className={`h-10 w-full rounded-ctl border border-btn-line bg-btn px-3 text-sm text-ink ${FOCUS_RING}`}
        data-testid="chapter-title"
      />
    </div>
  );
}

/** «Не сохранять» (prd 3.22.6.8, `excludedFromExport`). */
function ExcludeToggle({ carouselKey, excluded }: { carouselKey: CarouselKey; excluded: boolean }) {
  const setOverrides = useApp((s) => s.setOverrides);
  const id = useId();
  return (
    <div className="flex min-h-11 items-center gap-2">
      <input
        id={id}
        type="checkbox"
        checked={excluded}
        onChange={(e) => {
          const next = e.target.checked;
          setOverrides((o) => setExcludedFromExport(o, carouselKey, next));
        }}
        className="h-4 w-4 accent-ink"
        data-testid="exclude-from-export"
      />
      <label htmlFor={id} className="text-sm">
        {t('review.excludeFromExport')}
      </label>
    </div>
  );
}

/**
 * Carousel editor, opened by «Изменить» (prd 3.11.2, 3.22.6.4): the title field, the «Другие
 * варианты обложки» row (prd 3.16.7: one tap = the same override as ★, hidden when empty), a
 * swipeable row of slides rendered like the export (prd 3.11.1) with per-slide move left/right
 * (keyboard alternative to drag), set cover, crop/fit (hidden for the `original` format, prd
 * 3.22.3), replace from the alternates and remove; «Добавить фото» (prd 3.19.3; hidden at
 * `CAROUSEL_SIZE_MAX` = 20); «Не сохранять» (prd 3.22.6.8). The parked auto-enhance controls
 * (prd 3.20.5, 3.20.7) appear only with `FEATURES.autoEnhance`.
 */
export function CarouselEditor({
  carouselKey,
  carousel,
  look,
  format,
  title,
  excludedFromExport,
  onOpenSlide,
  onReplace,
  onAdd,
}: CarouselEditorProps) {
  const setOverrides = useApp((s) => s.setOverrides);
  const enhance = useApp((s) => s.overrides.enhance);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [before, setBefore] = useState(false);
  const order = carousel.slides.map((s) => s.itemId);
  const total = order.length;
  const coverOptions = visibleCoverOptions(carousel);
  const coverOptionsLabelId = useId();
  const showMode = format !== 'original'; // prd 3.22.3: no crop/fit for «Без обрезки»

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
    <div
      role="region"
      aria-label={t('review.editor.label', { title })}
      className="flex flex-col gap-4 rounded-card border border-line bg-panel p-4"
      data-testid="carousel-editor"
    >
      <TitleField key={title} carouselKey={carouselKey} title={title} />
      {coverOptions.length > 0 && (
        <div
          role="group"
          aria-labelledby={coverOptionsLabelId}
          className="flex flex-col gap-1"
          data-testid="cover-options"
        >
          <p id={coverOptionsLabelId} className="text-xs text-soft">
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
                    format={format}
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
              className={`flex w-36 shrink-0 snap-start flex-col gap-1.5 ${dragFrom === index ? 'opacity-50' : ''}`}
              data-testid="slide"
              data-item-id={slide.itemId}
              data-mode={slide.mode}
            >
              <div className="relative">
                <SlideThumb
                  slide={slide}
                  look={look}
                  format={format}
                  label={t('review.slide', { n: index + 1, total })}
                  onOpen={() => {
                    onOpenSlide(index);
                  }}
                  before={before}
                />
                {index === 0 && (
                  <span
                    className="absolute top-1 left-1 rounded-ctl bg-primary/85 px-1.5 py-0.5 text-xs text-primary-fg"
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
                {showMode && (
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
                )}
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
      <p className="text-xs text-muted">{t('review.dragHint')}</p>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ExcludeToggle carouselKey={carouselKey} excluded={excludedFromExport} />
        {total < CAROUSEL_SIZE_MAX && (
          <Button size="sm" onClick={onAdd} data-testid="carousel-add">
            {t('review.add.open')}
          </Button>
        )}
      </div>
      {FEATURES.autoEnhance && (
        <>
          <EnhanceToolbar />
          <EnhanceControls carouselKey={carouselKey} carousel={carousel} onBefore={setBefore} />
        </>
      )}
    </div>
  );
}
