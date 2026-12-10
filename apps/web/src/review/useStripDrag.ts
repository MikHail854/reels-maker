/**
 * Reorder of the slides in a carousel strip (prd 3.22.13.4), no DnD library: pointer events on
 * the tiles (bubbling from the slide's open button) and Alt+←/→ on a focused tile.
 * - mouse / pen: a press becomes a drag after moving ≥ 6 px; touch: after a 400 ms hold within
 *   8 px (a swipe keeps scrolling the strip). Until then the press is an ordinary click; after a
 *   drag the click is swallowed.
 * - while dragging the tile follows the pointer (transform), the others shift to preview the slot,
 *   the strip auto-scrolls near its edges (rAF loop) and touch scrolling is blocked (non-passive
 *   `touchmove`); Esc, pointercancel or a lost capture cancel the drag.
 * - drop / Alt+arrow → `onMove(from, to)`, a polite announcement «Кадр {n} из {k}» and the moved
 *   tile's open button gets the focus back (it may have lost it when the tile moved in the DOM).
 * The geometry is pure (`stripDrop.ts`).
 */
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { t } from '../app/i18n/ru';
import {
  DRAG_START_PX,
  edgeScrollStep,
  movedBeyond,
  stripDropIndex,
  TOUCH_HOLD_MS,
  TOUCH_SLOP_PX,
} from './stripDrop';

/** Marks the × button of a tile: never a drag source (prd 3.22.13.4). */
export const NO_DRAG_ATTR = 'data-no-drag';

/** A press on a tile that is not a drag yet. */
type Press = {
  readonly pointerId: number;
  readonly touch: boolean;
  readonly from: number;
  readonly tile: HTMLElement;
  readonly startX: number;
  readonly startY: number;
  lastX: number;
  timer: ReturnType<typeof setTimeout> | null;
  /** Removes the window listeners that end the press when released outside the tile. */
  unlisten: (() => void) | null;
};

/** A running drag; geometry in strip-content px, measured at its start. */
type Drag = {
  readonly pointerId: number;
  readonly from: number;
  readonly tile: HTMLElement;
  readonly startX: number;
  readonly startScroll: number;
  readonly centres: ReadonlyArray<number>;
  readonly stepPx: number;
  clientX: number;
};

/** What the strip renders while dragging. */
export type StripDragView = {
  readonly from: number;
  readonly over: number;
  /** Offset of the dragged tile from its place (px). */
  readonly dx: number;
  /** Dragged tile width + gap: how far the others shift (px). */
  readonly stepPx: number;
};

/** Handlers of one strip tile (`<li>`). */
export type TileDragProps = {
  readonly onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  readonly onPointerMove: (event: PointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (event: PointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: (event: PointerEvent<HTMLElement>) => void;
  readonly onLostPointerCapture: (event: PointerEvent<HTMLElement>) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  readonly onClickCapture: (event: MouseEvent<HTMLElement>) => void;
  readonly onContextMenu: (event: MouseEvent<HTMLElement>) => void;
};

type Options = {
  /** Slide ids in strip order. */
  readonly itemIds: ReadonlyArray<string>;
  /** False while the carousel is being saved: no drag, no keyboard move. */
  readonly enabled: boolean;
  readonly onMove: (from: number, to: number) => void;
};

/** Focus request applied after the next render: a slide's open button, or «Добавить фото». */
type FocusTarget = { readonly itemId: string | null };

function tilesOf(strip: HTMLElement): HTMLElement[] {
  return [...strip.querySelectorAll<HTMLElement>(':scope > [data-testid="row-slide"]')];
}

function viewOf(d: Drag, scrollLeft: number): StripDragView {
  const dx = d.clientX - d.startX + (scrollLeft - d.startScroll);
  const centre = (d.centres[d.from] ?? 0) + dx;
  return { from: d.from, over: stripDropIndex(d.centres, d.from, centre), dx, stepPx: d.stepPx };
}

/** Measures the strip for a drag of tile `from` (see {@link Drag}). */
function measure(strip: HTMLElement, from: number) {
  const box = strip.getBoundingClientRect();
  const rects = tilesOf(strip).map((el) => el.getBoundingClientRect());
  const gap = Number.parseFloat(getComputedStyle(strip).columnGap) || 0;
  return {
    startScroll: strip.scrollLeft,
    centres: rects.map((r) => r.left + r.width / 2 - box.left + strip.scrollLeft),
    stepPx: (rects[from]?.width ?? 0) + gap,
  };
}

function focusIn(strip: HTMLElement, target: FocusTarget): void {
  const selector =
    target.itemId === null
      ? '[data-testid="row-add"]'
      : `[data-testid="row-slide"][data-item-id="${CSS.escape(target.itemId)}"] [data-testid="slide-open"]`;
  strip.querySelector<HTMLElement>(selector)?.focus();
}

/** Pointer + keyboard reorder of one strip (see the module comment). */
export function useStripDrag({ itemIds, enabled, onMove }: Options) {
  const stripRef = useRef<HTMLOListElement>(null);
  const press = useRef<Press | null>(null);
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const suppressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refocus = useRef<FocusTarget | null>(null);
  const [view, setView] = useState<StripDragView | null>(null);
  const [announce, setAnnounce] = useState('');
  const latest = useRef({ itemIds, onMove });
  useLayoutEffect(() => {
    latest.current = { itemIds, onMove };
  });

  useLayoutEffect(() => {
    const target = refocus.current;
    const strip = stripRef.current;
    if (target === null || strip === null) return;
    refocus.current = null;
    focusIn(strip, target);
  });

  const clearPress = useCallback(() => {
    const p = press.current;
    if (p !== null && p.timer !== null) clearTimeout(p.timer);
    p?.unlisten?.();
    press.current = null;
  }, []);

  const cancel = useCallback(() => {
    clearPress();
    if (drag.current === null) return;
    drag.current = null;
    setView(null);
  }, [clearPress]);

  /** Moves the slide (drop or Alt+arrow), announces it and asks to refocus its button. */
  const commit = useCallback((from: number, to: number, keepFocus: boolean) => {
    const { itemIds: ids, onMove: move } = latest.current;
    const id = ids[from];
    if (from === to || id === undefined) return;
    if (keepFocus) refocus.current = { itemId: id };
    move(from, to);
    setAnnounce(t('review.strip.moved', { n: to + 1, k: ids.length }));
  }, []);

  const start = useCallback(
    (p: Press) => {
      const strip = stripRef.current;
      clearPress();
      if (strip === null) return;
      try {
        p.tile.setPointerCapture(p.pointerId);
      } catch {
        // The pointer is gone (synthetic or already released): the drag still runs on tile events.
      }
      navigator.vibrate?.(10); // prd 3.22.13.4
      const d: Drag = {
        pointerId: p.pointerId,
        from: p.from,
        tile: p.tile,
        startX: p.startX,
        clientX: p.lastX,
        ...measure(strip, p.from),
      };
      drag.current = d;
      setView(viewOf(d, strip.scrollLeft));
    },
    [clearPress],
  );

  const finish = useCallback(() => {
    const d = drag.current;
    const strip = stripRef.current;
    if (d === null || strip === null) return;
    const { from, over } = viewOf(d, strip.scrollLeft);
    const hadFocus = d.tile.contains(document.activeElement);
    drag.current = null;
    setView(null);
    // The click that ends a drag must not open the viewer (prd 3.22.13.4).
    suppressClick.current = true;
    if (suppressTimer.current !== null) clearTimeout(suppressTimer.current);
    suppressTimer.current = setTimeout(() => {
      suppressClick.current = false;
      suppressTimer.current = null;
    }, 0);
    commit(from, over, hadFocus);
  }, [commit]);

  useEdgeScroll(stripRef, drag, view !== null, setView);
  useDragGuards(stripRef, drag, view !== null, cancel);
  useEffect(() => {
    if (!enabled) cancel();
  }, [enabled, cancel]);
  useEffect(
    () => () => {
      clearPress();
      if (suppressTimer.current !== null) clearTimeout(suppressTimer.current);
    },
    [clearPress],
  );

  /** The press or drag of `pointerId`, if any (other pointers never end it). */
  const owns = (pointerId: number): boolean =>
    drag.current?.pointerId === pointerId || press.current?.pointerId === pointerId;

  const tileProps = (index: number): TileDragProps => ({
    onPointerDown: (event) => {
      suppressClick.current = false;
      const fromRemove = (event.target as Element).closest(`[${NO_DRAG_ATTR}]`) !== null;
      if (!enabled || fromRemove || event.button !== 0 || drag.current !== null) return;
      clearPress();
      const p: Press = {
        pointerId: event.pointerId,
        touch: event.pointerType === 'touch',
        from: index,
        tile: event.currentTarget,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        timer: null,
        unlisten: null,
      };
      // A release outside the tile (no capture before the drag) still ends the press.
      const end = (e: globalThis.PointerEvent): void => {
        if (e.pointerId === p.pointerId && press.current === p) clearPress();
      };
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
      p.unlisten = () => {
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
      };
      if (p.touch) {
        p.timer = setTimeout(() => {
          start(p);
        }, TOUCH_HOLD_MS);
      }
      press.current = p;
    },
    onPointerMove: (event) => {
      const d = drag.current;
      if (d !== null && d.pointerId === event.pointerId) {
        d.clientX = event.clientX;
        setView(viewOf(d, stripRef.current?.scrollLeft ?? d.startScroll));
        return;
      }
      const p = press.current;
      if (p === null || p.pointerId !== event.pointerId) return;
      if (!p.touch && (event.buttons & 1) === 0) {
        clearPress(); // the button was released where we did not see it: no phantom drag
        return;
      }
      p.lastX = event.clientX;
      const dx = event.clientX - p.startX;
      const dy = event.clientY - p.startY;
      if (p.touch) {
        if (movedBeyond(dx, dy, TOUCH_SLOP_PX)) clearPress(); // a swipe: let the strip scroll
      } else if (movedBeyond(dx, dy, DRAG_START_PX)) {
        start(p);
      }
    },
    onPointerUp: (event) => {
      const d = drag.current;
      if (d !== null && d.pointerId === event.pointerId) {
        d.clientX = event.clientX;
        finish();
        return;
      }
      clearPress();
    },
    onPointerCancel: (event) => {
      if (owns(event.pointerId)) cancel();
    },
    onLostPointerCapture: (event) => {
      // Only the tile's own capture: the inner button's implicit touch capture handed over to the
      // tile at drag start also fires (bubbling) lostpointercapture.
      if (event.target !== event.currentTarget) return;
      if (drag.current?.pointerId === event.pointerId) cancel();
    },
    onKeyDown: (event) => {
      if (!enabled || !event.altKey) return;
      // Only from the open button (not from «×»).
      if ((event.target as Element).closest('[data-testid="slide-open"]') === null) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const to = index + (event.key === 'ArrowLeft' ? -1 : 1);
      if (to < 0 || to >= latest.current.itemIds.length) return;
      commit(index, to, true);
    },
    onClickCapture: (event) => {
      if (!suppressClick.current) return;
      event.preventDefault();
      event.stopPropagation();
    },
    onContextMenu: (event) => {
      // A touch hold must not open the context menu / callout over a drag.
      if (press.current?.touch === true || drag.current !== null) event.preventDefault();
    },
  });

  /** Focus after the next render: a slide's open button, or «Добавить фото» (`null`). */
  const focusAfterRender = useCallback((itemId: string | null) => {
    refocus.current = { itemId };
  }, []);

  return { stripRef, view, announce, tileProps, focusAfterRender };
}

/**
 * rAF loop of the edge auto-scroll while dragging (prd 3.22.13.4): scrolls the strip when the
 * pointer is within 40 px of its edges and updates the preview; stops on drop, cancel and unmount.
 */
function useEdgeScroll(
  stripRef: { readonly current: HTMLOListElement | null },
  drag: { readonly current: Drag | null },
  dragging: boolean,
  setView: (view: StripDragView) => void,
): void {
  useEffect(() => {
    if (!dragging) return;
    let frame = 0;
    const tick = (): void => {
      const strip = stripRef.current;
      const d = drag.current;
      if (strip === null || d === null) return;
      const box = strip.getBoundingClientRect();
      const step = edgeScrollStep(d.clientX, box.left, box.right);
      if (step !== 0) {
        const before = strip.scrollLeft;
        strip.scrollLeft = before + step;
        if (strip.scrollLeft !== before) setView(viewOf(d, strip.scrollLeft));
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [dragging, stripRef, drag, setView]);
}

/**
 * While a drag runs: Esc cancels it (prd 3.22.13.4) and touch scrolling of the page / strip is
 * blocked (a non-passive `touchmove`; React's touch listeners are passive).
 */
function useDragGuards(
  stripRef: { readonly current: HTMLOListElement | null },
  drag: { readonly current: Drag | null },
  dragging: boolean,
  cancel: () => void,
): void {
  useEffect(() => {
    const strip = stripRef.current;
    if (strip === null) return;
    const onTouchMove = (event: TouchEvent): void => {
      if (drag.current !== null && event.cancelable) event.preventDefault();
    };
    strip.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => {
      strip.removeEventListener('touchmove', onTouchMove);
    };
  }, [stripRef, drag]);
  useEffect(() => {
    if (!dragging) return;
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
    };
  }, [dragging, cancel]);
}
