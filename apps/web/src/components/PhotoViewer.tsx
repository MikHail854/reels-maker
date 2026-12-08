import { IDENTITY_COLOR, isAppError } from '@trip-pack/core';
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import { t } from '../app/i18n/ru';
import { reportRunError } from '../pipeline/errors';
import type { ImageAdjust } from '../review/mediaService';
import { useDialogFocus } from '../review/useDialogFocus';
import { useMediaService } from '../review/useMediaService';
import { HoldButton } from './HoldButton';
import {
  type Box,
  clampView,
  FIT_VIEW,
  fitBox,
  maxZoom,
  screenDecodeSize,
  swipeStep,
  ZOOM_STEP,
  type ZoomView,
  zoomAt,
} from '../review/zoom';

/** An action of the viewed list (replace, remove, restore…), shown under the photo. */
export type ViewerAction = {
  /** Stable id; the button gets `data-testid="viewer-action-<id>"`. */
  readonly id: string;
  readonly label: string;
  readonly onSelect: () => void;
  /** Close the viewer after the action (e.g. a replacement). */
  readonly closeAfter?: boolean;
};

/** Props of {@link PhotoViewer}. */
export type PhotoViewerProps = {
  /** The list being browsed (neighbours = swipe / arrow keys). It may change while open. */
  readonly itemIds: ReadonlyArray<string>;
  readonly startIndex: number;
  /** Actions for the shown item (re-evaluated on every render). */
  readonly actionsFor?: (itemId: string) => ReadonlyArray<ViewerAction>;
  /** Called once the viewer has closed (Esc, close button, browser/Android back). */
  readonly onClose: () => void;
  /**
   * Colour + look of an item (the slides viewer, prd 3.20.7): the photo is rendered full frame
   * with them and «До/после» is offered; null / absent = the plain original.
   */
  readonly adjustFor?: (itemId: string) => ImageAdjust | null;
};

/** Wheel delta → zoom factor (engineering value). */
const WHEEL_ZOOM_PER_PX = 0.002;

const CONTROL =
  'rounded-md border border-white/40 px-3 py-2 text-sm font-medium hover:bg-white/10 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white';

/** How the shown image is coloured (`data-render` for E2E). */
type RenderKind = 'plain' | 'enhanced' | 'before';
type Shown = { readonly id: string; readonly full: boolean; readonly tone: string };
type Loaded = {
  readonly id: string;
  readonly state: 'ready' | 'error';
  readonly kind?: RenderKind;
};
type Gesture =
  | { kind: 'pan'; x: number; y: number; view: ZoomView }
  | { kind: 'pinch'; dist: number; mx: number; my: number; view: ZoomView }
  | { kind: 'done' };

function isViewerState(state: unknown, token: string): boolean {
  return (
    typeof state === 'object' &&
    state !== null &&
    (state as { tripPackViewer?: unknown }).tripPackViewer === token
  );
}

/** Kept zoomed renders of one photo, keyed by tone (prd 3.20.7 «До/после» while zoomed). */
type FullRenders = { readonly id: string; readonly byTone: Map<string, ImageBitmap> };

/** Most zoomed renders kept: the enhanced one and the «до» one (each up to ≈ 64 MB). */
const FULL_RENDERS_MAX = 2;

function closeRenders(renders: FullRenders | null): void {
  for (const bitmap of renders?.byTone.values() ?? []) bitmap.close();
  renders?.byTone.clear();
}

/** Keeps `bitmap` as the render of `tone`, evicting the oldest beyond {@link FULL_RENDERS_MAX}. */
function keepRender(renders: FullRenders, tone: string, bitmap: ImageBitmap): void {
  renders.byTone.get(tone)?.close();
  renders.byTone.delete(tone);
  renders.byTone.set(tone, bitmap);
  for (const [key, old] of renders.byTone) {
    if (renders.byTone.size <= FULL_RENDERS_MAX) break;
    old.close();
    renders.byTone.delete(key);
  }
}

/** The adjust of a `tone` key (`''` = plain original). */
function parseAdjust(tone: string): ImageAdjust | undefined {
  return tone === '' ? undefined : (JSON.parse(tone) as ImageAdjust);
}

/** Logs unexpected failures once; returns true for real failures (not cancellation). */
function failed(error: unknown): boolean {
  if (isAppError(error) && error.code === 'E_CANCELLED') return false;
  if (!isAppError(error) || error.code === 'E_INTERNAL') reportRunError(error, 'viewer image');
  return true;
}

/**
 * Closing through the browser history: opening pushes an entry, so browser / Android back closes
 * the viewer (prd 3.11.5); Esc and the close button go back through the same entry.
 */
function useHistoryClose(onClose: () => void): () => void {
  const onCloseRef = useRef(onClose);
  const tokenRef = useRef<string | null>(null);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    const token = crypto.randomUUID();
    tokenRef.current = token;
    history.pushState({ tripPackViewer: token }, '');
    const onPop = (): void => {
      onCloseRef.current();
    };
    addEventListener('popstate', onPop);
    return () => {
      removeEventListener('popstate', onPop);
    };
  }, []);
  return useCallback(() => {
    const token = tokenRef.current;
    if (token !== null && isViewerState(history.state, token)) history.back();
    else onCloseRef.current();
  }, []);
}

/** Measured CSS size of an element (ResizeObserver). */
function useElementSize(ref: RefObject<HTMLElement | null>): Box {
  const [size, setSize] = useState<Box>({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect !== undefined) setSize({ width: rect.width, height: rect.height });
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [ref]);
  return size;
}

/**
 * Full-screen photo preview (prd 3.11.5): the original decoded to the screen size (EXIF orientation
 * applied, HEIC through media-web), pinch / wheel / double-click / button zoom up to 100 % pixels
 * (a full-resolution decode replaces the screen-size one on the first zoom), pan when zoomed,
 * swipe / arrow keys to the neighbours of `itemIds`, Esc / back closes. Focus is trapped while
 * open and restored on close; the page does not scroll behind it. Generic: the caller passes the
 * list and its actions (review slides, alternates, chapter photos, the Excluded bin). With
 * `adjustFor` (slides) the photo is shown with its slide colour and the trip look through the slide
 * renderer, and a hold button «До/после» shows it with the identity colour (prd 3.20.7).
 */
export function PhotoViewer({
  itemIds,
  startIndex,
  actionsFor,
  onClose,
  adjustFor,
}: PhotoViewerProps) {
  const service = useMediaService();
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const shownRef = useRef<Shown | null>(null);
  /** Zoomed renders of the shown photo by tone (enhanced / «до»), so a hold swaps them at once. */
  const fullRenders = useRef<FullRenders | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<Gesture | null>(null);
  const trapTab = useDialogFocus(rootRef);
  const requestClose = useHistoryClose(onClose);
  const stage = useElementSize(stageRef);

  const [pos, setPos] = useState(() => ({ id: itemIds[startIndex] ?? null, index: startIndex }));
  const found = pos.id === null ? -1 : itemIds.indexOf(pos.id);
  const index = found >= 0 ? found : Math.max(0, Math.min(pos.index, itemIds.length - 1));
  const itemId = itemIds[index] ?? null;
  const [viewState, setViewState] = useState<{ id: string | null; view: ZoomView }>({
    id: null,
    view: FIT_VIEW,
  });
  const view = viewState.id === itemId ? viewState.view : FIT_VIEW;
  const [fullFor, setFullFor] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const status = loaded !== null && loaded.id === itemId ? loaded.state : 'loading';
  const [before, setBefore] = useState(false);

  const dpr = typeof devicePixelRatio === 'number' ? devicePixelRatio : 1;
  const item = itemId === null || service === null ? null : service.item(itemId);
  const fitted = item === null ? { width: 0, height: 0 } : fitBox(item.width, item.height, stage);
  const max = item === null ? 1 : maxZoom(item.width, fitted, dpr);
  const actions = itemId === null || actionsFor === undefined ? [] : actionsFor(itemId);
  const slideAdjust = itemId === null || adjustFor === undefined ? null : adjustFor(itemId);
  const adjust =
    slideAdjust !== null && before ? { ...slideAdjust, color: IDENTITY_COLOR } : slideAdjust;
  /** Shown colour as a value key: effects re-render only when the colour really changes. */
  const tone = adjust === null ? '' : JSON.stringify(adjust);
  const kind: RenderKind = adjust === null ? 'plain' : before ? 'before' : 'enhanced';

  useEffect(() => {
    if (itemIds.length === 0) requestClose();
  }, [itemIds.length, requestClose]);

  useEffect(() => {
    const { overflow } = document.body.style;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = overflow;
    };
  }, []);

  // Screen-size decode of the shown item (prd 3.11.5); a full-resolution image is never replaced.
  useEffect(() => {
    const canvas = canvasRef.current;
    const it = itemId === null || service === null ? null : service.item(itemId);
    if (canvas === null || service === null || it === null || stage.width === 0) return;
    const ctx = canvas.getContext('bitmaprenderer');
    const shown = shownRef.current;
    // A zoomed (full-resolution) image is kept; the full-resolution effect re-renders its colour.
    if (shown?.id === it.id && shown.full) return;
    if (shown !== null && shown.id !== it.id) {
      ctx?.transferFromImageBitmap(null);
      shownRef.current = null;
    }
    if (fullRenders.current !== null && fullRenders.current.id !== it.id) {
      closeRenders(fullRenders.current);
      fullRenders.current = null;
    }
    const c = new AbortController();
    const target = screenDecodeSize(it.width, it.height, stage, dpr);
    const adjusted = parseAdjust(tone);
    service
      .image(it.id, target, c.signal, adjusted)
      .then(
        (bitmap) => ({ bitmap, kind }),
        async (error: unknown) => {
          // A failed adjusted render falls back to the plain original (the photo stays viewable).
          if (adjusted === undefined || c.signal.aborted || !failed(error)) throw error;
          const bitmap = await service.image(it.id, target, c.signal);
          return { bitmap, kind: 'plain' as RenderKind };
        },
      )
      .then(
        ({ bitmap, kind: shownKind }) => {
          const now = shownRef.current;
          if (c.signal.aborted || ctx === null || (now?.id === it.id && now.full)) {
            bitmap.close();
            return;
          }
          ctx.transferFromImageBitmap(bitmap);
          shownRef.current = { id: it.id, full: false, tone };
          setLoaded({ id: it.id, state: 'ready', kind: shownKind });
        },
        (error: unknown) => {
          if (!c.signal.aborted && failed(error)) setLoaded({ id: it.id, state: 'error' });
        },
      );
    return () => {
      c.abort();
    };
  }, [service, itemId, stage, dpr, tone, kind]);

  // Full-resolution decode once the user zooms in (prd 3.11.5: zoom to 100 % pixels).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null || service === null || fullFor === null || fullFor !== itemId) return;
    const it = service.item(fullFor);
    const shown = shownRef.current;
    if (it === null || (shown?.id === fullFor && shown.full && shown.tone === tone)) return;
    const ctx = canvas.getContext('bitmaprenderer');
    const c = new AbortController();
    const size = { widthPx: it.width, heightPx: it.height };
    let renders = fullRenders.current;
    if (renders?.id !== fullFor) {
      closeRenders(renders);
      renders = { id: fullFor, byTone: new Map() };
      fullRenders.current = renders;
    }
    const kept = renders;
    const hit = tone === '' ? undefined : kept.byTone.get(tone);
    const render =
      hit !== undefined
        ? createImageBitmap(hit) // instant «До/после» swap after the first render
        : service.image(fullFor, size, c.signal, parseAdjust(tone)).then((bitmap) => {
            if (tone === '' || fullRenders.current !== kept) return bitmap;
            keepRender(kept, tone, bitmap);
            return createImageBitmap(bitmap);
          });
    render.then(
      (bitmap) => {
        if (c.signal.aborted || ctx === null) {
          bitmap.close();
          return;
        }
        ctx.transferFromImageBitmap(bitmap);
        shownRef.current = { id: fullFor, full: true, tone };
        setLoaded({ id: fullFor, state: 'ready', kind });
      },
      (error: unknown) => {
        failed(error); // the screen-size image stays
      },
    );
    return () => {
      c.abort();
    };
  }, [service, fullFor, itemId, tone, kind]);

  // Release the shown bitmap, the kept zoomed renders and the cached decodes when the viewer
  // closes.
  const serviceRef = useRef(service);
  useEffect(() => {
    serviceRef.current = service;
  });
  useEffect(() => {
    const canvas = canvasRef.current;
    return () => {
      canvas?.getContext('bitmaprenderer')?.transferFromImageBitmap(null);
      shownRef.current = null;
      closeRenders(fullRenders.current);
      fullRenders.current = null;
      serviceRef.current?.releaseViewerSources();
    };
  }, []);

  const go = (step: number): void => {
    const next = Math.max(0, Math.min(itemIds.length - 1, index + step));
    if (next === index) return;
    setPos({ id: itemIds[next] ?? null, index: next });
  };

  const setView = (next: ZoomView): void => {
    setViewState({ id: itemId, view: next });
    if (next.scale > 1 && itemId !== null) setFullFor(itemId);
  };

  const zoomBy = (factor: number, px = 0, py = 0, from: ZoomView = view): void => {
    setView(zoomAt(from, factor, px, py, fitted, stage, max));
  };

  /** Point relative to the stage centre, CSS px. */
  const stagePoint = (clientX: number, clientY: number): { x: number; y: number } => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (rect === undefined) return { x: 0, y: 0 };
    return { x: clientX - rect.left - rect.width / 2, y: clientY - rect.top - rect.height / 2 };
  };

  const wheelRef = useRef<(event: WheelEvent) => void>(() => undefined);
  useEffect(() => {
    wheelRef.current = (event) => {
      event.preventDefault();
      const p = stagePoint(event.clientX, event.clientY);
      zoomBy(Math.exp(-event.deltaY * WHEEL_ZOOM_PER_PX), p.x, p.y);
    };
  });
  useEffect(() => {
    const el = stageRef.current;
    if (el === null) return;
    const onWheel = (event: WheelEvent): void => {
      wheelRef.current(event);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
    };
  }, []);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const pts = [...pointers.current.values()];
    const [a, b] = pts;
    if (pts.length === 1 && a !== undefined) {
      gesture.current = { kind: 'pan', x: a.x, y: a.y, view };
    } else if (pts.length === 2 && a !== undefined && b !== undefined) {
      const mid = stagePoint((a.x + b.x) / 2, (a.y + b.y) / 2);
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      gesture.current = { kind: 'pinch', dist, mx: mid.x, my: mid.y, view };
    }
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const g = gesture.current;
    const [a, b] = [...pointers.current.values()];
    if (g?.kind === 'pinch' && a !== undefined && b !== undefined && g.dist > 0) {
      zoomBy(Math.hypot(a.x - b.x, a.y - b.y) / g.dist, g.mx, g.my, g.view);
    } else if (g?.kind === 'pan' && g.view.scale > 1 && a !== undefined) {
      const moved = { ...g.view, x: g.view.x + a.x - g.x, y: g.view.y + a.y - g.y };
      setView(clampView(moved, fitted, stage, max));
    }
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>): void => {
    const g = gesture.current;
    pointers.current.delete(event.pointerId);
    if (g?.kind === 'pan' && g.view.scale === 1) {
      const step = swipeStep(event.clientX - g.x, event.clientY - g.y);
      if (step !== 0) go(step);
    }
    gesture.current = pointers.current.size === 0 ? null : { kind: 'done' };
  };

  const onDoubleClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (view.scale > 1) {
      setView(FIT_VIEW);
      return;
    }
    const p = stagePoint(event.clientX, event.clientY);
    zoomBy(max, p.x, p.y, FIT_VIEW);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    trapTab(event);
    const keys: Record<string, () => void> = {
      Escape: requestClose,
      ArrowLeft: () => {
        go(-1);
      },
      ArrowRight: () => {
        go(1);
      },
      '+': () => {
        zoomBy(ZOOM_STEP);
      },
      '=': () => {
        zoomBy(ZOOM_STEP);
      },
      '-': () => {
        zoomBy(1 / ZOOM_STEP);
      },
      '0': () => {
        setView(FIT_VIEW);
      },
    };
    const handler = keys[event.key];
    if (handler === undefined) return;
    event.preventDefault();
    handler();
  };

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={t('viewer.title')}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="fixed inset-0 z-50 flex flex-col bg-black text-white"
      data-testid="photo-viewer"
      data-item-id={itemId ?? ''}
    >
      <div className="flex items-center gap-2 p-2">
        <p
          className="min-w-0 flex-1 truncate text-sm"
          aria-live="polite"
          data-testid="viewer-position"
        >
          {t('viewer.position', { n: index + 1, total: itemIds.length })}
          {item !== null ? ` · ${item.fileName}` : ''}
        </p>
        <button type="button" onClick={requestClose} className={CONTROL} data-testid="viewer-close">
          {t('viewer.close')}
        </button>
      </div>
      <div
        ref={stageRef}
        className="relative flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden select-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
      >
        <canvas
          ref={canvasRef}
          style={{
            width: `${String(fitted.width)}px`,
            height: `${String(fitted.height)}px`,
            transform: `translate(${String(view.x)}px, ${String(view.y)}px) scale(${String(view.scale)})`,
          }}
          className="shrink-0"
          data-testid="viewer-canvas"
          data-state={status}
          data-scale={view.scale}
          data-render={loaded?.id === itemId ? loaded.kind : undefined}
        />
        {status === 'loading' && (
          <span className="absolute text-sm text-white/70">{t('viewer.loading')}</span>
        )}
        {status === 'error' && (
          <span role="alert" className="absolute text-sm text-red-300">
            {t('error.E_DECODE_FAILED')}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2 p-2">
        <button
          type="button"
          onClick={() => {
            go(-1);
          }}
          disabled={index <= 0}
          aria-label={t('viewer.prev')}
          className={CONTROL}
          data-testid="viewer-prev"
        >
          ←
        </button>
        <button
          type="button"
          onClick={() => {
            zoomBy(1 / ZOOM_STEP);
          }}
          disabled={view.scale <= 1}
          aria-label={t('viewer.zoomOut')}
          className={CONTROL}
          data-testid="viewer-zoom-out"
        >
          −
        </button>
        <button
          type="button"
          onClick={() => {
            zoomBy(ZOOM_STEP);
          }}
          disabled={view.scale >= max}
          aria-label={t('viewer.zoomIn')}
          className={CONTROL}
          data-testid="viewer-zoom-in"
        >
          +
        </button>
        <button
          type="button"
          onClick={() => {
            go(1);
          }}
          disabled={index >= itemIds.length - 1}
          aria-label={t('viewer.next')}
          className={CONTROL}
          data-testid="viewer-next"
        >
          →
        </button>
        {slideAdjust !== null && (
          <HoldButton
            label={t('review.enhance.beforeAfter')}
            hint={t('review.enhance.beforeAfterHint')}
            onHold={setBefore}
            className={`${CONTROL} aria-pressed:bg-white/20`}
            testId="viewer-before-after"
          />
        )}
      </div>
      {actions.length > 0 && (
        <div className="flex flex-wrap justify-center gap-2 px-2 pb-4">
          {actions.map((action) => (
            <button
              key={action.id}
              type="button"
              onClick={() => {
                action.onSelect();
                if (action.closeAfter === true) requestClose();
              }}
              className={CONTROL}
              data-testid={`viewer-action-${action.id}`}
            >
              {action.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
