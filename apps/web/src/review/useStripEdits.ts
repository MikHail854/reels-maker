/**
 * Strip edits of the carousel rows (prd 3.22.13.3–4): reorder (`moveSlide`) and remove
 * (`removeSlide`, the photo becomes an alternate) with the «Кадр убран» toast. Its «Вернуть»
 * (prd 3.24.1.7) calls the store's `undo()` when the removal is still the latest history step;
 * otherwise (other edits after it, or no history step) it restores that carousel's override entry
 * as it was before the removal (`restoreCarousel`, a new step; other carousels' edits made
 * meanwhile are kept). Only the last removal is undoable: a newer one replaces the toast. After «Вернуть» the restored photo's open button gets the focus. Once that
 * carousel is being saved (prd 3.22.13.4: no strip edits then) the toast is dropped and a late
 * «Вернуть» is ignored.
 */
import type { CarouselOverride } from '@trip-pack/core';
import { useEffect, useLayoutEffect, useRef } from 'react';

import { t } from '../app/i18n/ru';
import { appStore, useApp } from '../app/store';
import type { ToastQueue } from '../components/ui/toastQueue';
import { moveSlide, removeSlide, restoreCarousel } from './edits';
import type { RowModel } from './layout';
import type { StripEdit } from './Strip';

/** prd 3.22.13.3: the «Кадр убран» toast with «Вернуть» stays 5 s. */
export const UNDO_TOAST_MS = 5000;
/** Toast tag of a removal: a newer removal replaces the older toast. */
export const REMOVE_TAG = 'strip-remove';

type Refocus = { readonly key: string; readonly itemId: string };

/** Open button of slide `itemId` in carousel row `key`, if rendered. */
function slideButton(key: string, itemId: string): HTMLElement | null {
  const row = `[data-testid="carousel-row"][data-key="${CSS.escape(key)}"]`;
  const tile = `[data-testid="row-slide"][data-item-id="${CSS.escape(itemId)}"]`;
  return document.querySelector<HTMLElement>(`${row} ${tile} [data-testid="slide-open"]`);
}

/**
 * `editFor(row)` = the strip edits of a row; `toasts` shows / drops the undo toast; `saving(key)`
 * tells whether carousel `key` is being saved (save running or ready to share).
 */
export function useStripEdits(
  toasts: Pick<ToastQueue, 'push' | 'drop'>,
  saving: (key: string) => boolean,
) {
  const setOverrides = useApp((s) => s.setOverrides);
  const refocus = useRef<Refocus | null>(null);
  /** Carousel of the undoable removal (the toast shown or queued), if any. */
  const undoKey = useRef<string | null>(null);
  const savingRef = useRef(saving);
  const { push, drop } = toasts;

  useLayoutEffect(() => {
    savingRef.current = saving;
    const key = undoKey.current;
    if (key !== null && saving(key)) {
      undoKey.current = null;
      drop(REMOVE_TAG, key);
    }
  });

  // The queue outlives the group in the review: leaving the group takes its undo toast along.
  useEffect(
    () => () => {
      const key = undoKey.current;
      undoKey.current = null;
      if (key !== null) drop(REMOVE_TAG, key);
    },
    [drop],
  );

  useLayoutEffect(() => {
    const target = refocus.current;
    if (target === null) return;
    refocus.current = null;
    slideButton(target.key, target.itemId)?.focus();
  });

  const editFor = (row: RowModel): StripEdit => {
    const order = row.carousel.slides.map((s) => s.itemId);
    return {
      onMove: (from, to) => {
        setOverrides((o) => moveSlide(o, row.key, order, from, to)); // index 0 = cover (prd 2.3)
      },
      onRemove: (itemId) => {
        const before: { taken: boolean; entry?: CarouselOverride } = { taken: false };
        const stepBefore = appStore.getState().lastStepId;
        setOverrides((o) => {
          const next = removeSlide(o, row.key, order, itemId);
          if (next !== o) {
            before.taken = true;
            const entry = o.carousels[row.key];
            if (entry !== undefined) before.entry = entry;
          }
          return next;
        });
        if (!before.taken) return false;
        const step = appStore.getState().lastStepId; // the removal's step (prd 3.24.1.7)
        const recorded = step !== null && step !== stepBefore;
        undoKey.current = row.key;
        push(t('review.strip.removed'), {
          tag: REMOVE_TAG,
          owner: row.key,
          durationMs: UNDO_TOAST_MS,
          action: {
            label: t('review.strip.undo'),
            onClick: () => {
              if (undoKey.current === row.key) undoKey.current = null;
              if (savingRef.current(row.key)) return; // prd 3.22.13.4: no edits while saving
              refocus.current = { key: row.key, itemId };
              const state = appStore.getState();
              if (recorded && state.lastStepId === step && state.canUndo && !state.exporting) {
                state.undo(); // prd 3.24.1.7: still the latest step → revert exactly that edit
                return;
              }
              setOverrides((o) => restoreCarousel(o, row.key, before.entry));
            },
          },
        });
        return true;
      },
    };
  };

  return { editFor };
}
