import type { Carousel, Look } from '@trip-pack/core';
import { useId, useState } from 'react';

import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import {
  carouselEnhanceOn,
  type CarouselKey,
  clearSuspect,
  confirmSuspects,
  setCarouselEnhance,
  setExcludedFromExport,
  setTitle,
} from '../review/edits';
import type { ViewerSource } from '../review/viewerSource';
import { CarouselEditor } from './CarouselEditor';
import { HoldButton } from './HoldButton';
import { PhotoThumb } from './SlideThumb';
import { FEATURES } from '../app/features';

/** Chapter photos shown per page (prd §5: trips up to 3000 photos). */
const PHOTOS_PAGE = 60;

const BUTTON =
  'rounded-md border border-neutral-300 px-3 py-1.5 text-sm font-medium hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';
const GRID = 'grid grid-cols-3 gap-2 sm:grid-cols-5';

/** What a card shows: a chapter or the trip summary (prd 3.11.1). */
export type CardModel = {
  /** Chapter id or `SUMMARY_KEY`. */
  readonly key: CarouselKey;
  readonly isSummary: boolean;
  readonly title: string;
  /** `"12–14 мая"` on local wall time; null when unknown. */
  readonly dates: string | null;
  /** Kept photos / videos / excluded (chapters only). */
  readonly counts: {
    readonly photos: number;
    readonly videos: number;
    readonly excluded: number;
  } | null;
  readonly carousel: Carousel | null;
  readonly excludedFromExport: boolean;
  /** Kept photos of the chapter (empty for the summary). */
  readonly photoIds: ReadonlyArray<string>;
  /** Suspects of the chapter (prd 3.11.6). */
  readonly suspects: ReadonlyArray<string>;
};

type ChapterCardProps = {
  readonly model: CardModel;
  readonly look: Look;
  readonly onOpen: (source: ViewerSource, index: number) => void;
  readonly onReplace: (key: CarouselKey, itemId: string) => void;
  /** Opens the «Добавить фото» picker of carousel `key` (prd 3.19.3). */
  readonly onAdd: (key: CarouselKey) => void;
};

/**
 * Carousel enhance controls (prd 3.20.7): the switch «Улучшение» (prd 3.20.5, clears the photo
 * switches of its slides) and the hold button «До/после» (not persisted).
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
          className="h-4 w-4"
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
        className={`${BUTTON} aria-pressed:bg-neutral-200`}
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
      <label htmlFor={id} className="sr-only">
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
        className="w-full rounded-md border border-transparent px-1 py-0.5 text-lg font-semibold hover:border-neutral-300 focus-visible:border-neutral-400 focus-visible:outline-2 focus-visible:outline-blue-600"
        data-testid="chapter-title"
      />
    </div>
  );
}

function SuspectsGroup({
  ids,
  onOpen,
}: {
  ids: ReadonlyArray<string>;
  onOpen: (index: number) => void;
}) {
  const setOverrides = useApp((s) => s.setOverrides);
  return (
    <section
      className="flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 p-3"
      data-testid="suspects"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">{t('review.suspects.title')}</h3>
        <button
          type="button"
          className={BUTTON}
          onClick={() => {
            setOverrides((o) => confirmSuspects(o, ids));
          }}
          data-testid="suspects-confirm-all"
        >
          {t('review.suspects.confirmAll')}
        </button>
      </div>
      <p className="text-xs text-neutral-600">{t('review.suspects.hint')}</p>
      <ul className={GRID}>
        {ids.map((id, index) => (
          <li key={id} className="flex flex-col gap-1" data-testid="suspect" data-item-id={id}>
            <PhotoThumb
              itemId={id}
              label={t('review.photo.open', { n: index + 1 })}
              onOpen={() => {
                onOpen(index);
              }}
            />
            <button
              type="button"
              className={`${BUTTON} text-xs`}
              onClick={() => {
                setOverrides((o) => confirmSuspects(o, [id]));
              }}
              data-testid="suspect-confirm"
            >
              {t('review.suspects.confirm')}
            </button>
            <button
              type="button"
              className={`${BUTTON} text-xs`}
              onClick={() => {
                setOverrides((o) => clearSuspect(o, id));
              }}
              data-testid="suspect-keep"
            >
              {t('review.suspects.keep')}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PhotoGrid({
  ids,
  onOpen,
}: {
  ids: ReadonlyArray<string>;
  onOpen: (index: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(PHOTOS_PAGE);
  if (ids.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        className={`${BUTTON} self-start`}
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
        }}
        data-testid="chapter-photos-toggle"
      >
        {open ? t('review.photos.hide') : t('review.photos.show', { n: ids.length })}
      </button>
      {open && (
        <>
          <ul className={GRID} data-testid="chapter-photos">
            {ids.slice(0, shown).map((id, index) => (
              <li key={id}>
                <PhotoThumb
                  itemId={id}
                  label={t('review.photo.open', { n: index + 1 })}
                  onOpen={() => {
                    onOpen(index);
                  }}
                />
              </li>
            ))}
          </ul>
          {ids.length > shown && (
            <button
              type="button"
              className={`${BUTTON} self-center`}
              onClick={() => {
                setShown((n) => n + PHOTOS_PAGE);
              }}
            >
              {t('review.photos.more')}
            </button>
          )}
        </>
      )}
    </div>
  );
}

/**
 * A chapter or the "Итоги поездки" card (prd 3.11.1): title (renamable), dates, counts, the
 * carousel editor (or a note when the chapter has < 3 photos, prd 3.6.5), "exclude from export",
 * the suspects group (prd 3.11.6) and the chapter's photos (lazy, paged).
 */
export function ChapterCard({ model, look, onOpen, onReplace, onAdd }: ChapterCardProps) {
  const setOverrides = useApp((s) => s.setOverrides);
  const exportId = useId();
  const [before, setBefore] = useState(false);
  const { key, counts, carousel } = model;
  return (
    <article
      className={`flex flex-col gap-3 rounded-lg border p-3 ${model.isSummary ? 'border-neutral-900' : 'border-neutral-300'} ${model.excludedFromExport ? 'bg-neutral-100' : ''}`}
      data-testid={model.isSummary ? 'summary-card' : 'chapter-card'}
      data-key={key}
    >
      <header className="flex flex-col gap-1">
        {model.isSummary && (
          <p className="text-xs font-medium tracking-wide text-neutral-500 uppercase">
            {t('review.summaryBadge')}
          </p>
        )}
        <TitleField key={model.title} carouselKey={key} title={model.title} />
        <p className="px-1 text-sm text-neutral-600" data-testid="chapter-meta">
          {[
            model.dates,
            counts === null
              ? null
              : t('review.counts', {
                  photos: counts.photos,
                  videos: counts.videos,
                  excluded: counts.excluded,
                }),
          ]
            .filter((part) => part !== null)
            .join(' · ')}
        </p>
      </header>
      {carousel === null ? (
        <p className="text-sm text-neutral-600" data-testid="no-carousel">
          {t('review.noCarousel')}
        </p>
      ) : (
        <>
          <CarouselEditor
            carouselKey={key}
            carousel={carousel}
            look={look}
            onOpenSlide={(index) => {
              onOpen({ kind: 'slides', key }, index);
            }}
            onReplace={(itemId) => {
              onReplace(key, itemId);
            }}
            onAdd={() => {
              onAdd(key);
            }}
            before={before}
          />
          {FEATURES.autoEnhance && (
            <EnhanceControls carouselKey={key} carousel={carousel} onBefore={setBefore} />
          )}
          <div className="flex items-center gap-2">
            <input
              id={exportId}
              type="checkbox"
              checked={model.excludedFromExport}
              onChange={(e) => {
                const excluded = e.target.checked;
                setOverrides((o) => setExcludedFromExport(o, key, excluded));
              }}
              className="h-4 w-4"
              data-testid="exclude-from-export"
            />
            <label htmlFor={exportId} className="text-sm">
              {t('review.excludeFromExport')}
            </label>
          </div>
        </>
      )}
      {model.suspects.length > 0 && (
        <SuspectsGroup
          ids={model.suspects}
          onOpen={(index) => {
            onOpen({ kind: 'suspects', key }, index);
          }}
        />
      )}
      <PhotoGrid
        ids={model.photoIds}
        onOpen={(index) => {
          onOpen({ kind: 'photos', key }, index);
        }}
      />
    </article>
  );
}
