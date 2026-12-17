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
import { useDialogFocus } from './ui/useDialogFocus';
import { useMediaService } from '../review/useMediaService';
import { HoldButton } from './HoldButton';
import {
  type Box,
  centredOffset,
  clampView,
  FIT_VIEW,
  fitBox,
  maxZoom,
  pixelBox,
  screenDecodeSize,
  swipeStep,
  ZOOM_STEP,
  type ZoomView,
  zoomAt,
} from '../review/zoom';

/** An action on the shown photo (only the parked «Улучшение» switch, prd 3.20.5). */
export type ViewerAction = {
  /** Stable id; the button gets `data-testid="viewer-action-<id>"`. */
  readonly id: string;
  readonly label: string;
  readonly onSelect: () => void;
};

/** Props of {@link PhotoViewer}. */
import { selectedClip } from '../review/carousel';
import { ClipPreview } from './ClipPreview';

export type PhotoViewerProps = {
  readonly soundtrack?: { url: string; bpm: number; start: number };
  readonly clipFiles?: ReadonlyMap<string, File>;
  /** The list being browsed (neighbours = swipe / arrow keys). It may change while open. */
  readonly itemIds: ReadonlyArray<string>;
  readonly startIndex: number;
  /** Actions for the shown item (re-evaluated on every render). */
  readonly actionsFor?: (itemId: string) => ReadonlyArray<ViewerAction>;
  /** Called once the viewer has closed (Esc, close button, backdrop, browser/Android back). */
  readonly onClose: () => void;
  /**
   * Colour + look of an item (the slides viewer, prd 3.20.7): the photo is rendered full frame
   * with them and «До/после» is offered; null / absent = the plain original.
   */
  readonly adjustFor?: (itemId: string) => ImageAdjust | null;
};

/** Wheel delta → zoom factor (engineering value). */
const WHEEL_ZOOM_PER_PX = 0.002;

/** Pointer travel (CSS px) up to which a press on the photo or backdrop still counts as a click. */
const CLICK_SLOP_PX = 8;

/**
 * Presses this soon after opening are ignored: the second click of a double-click on the
 * thumbnail lands on the viewer that has just opened (the usual OS double-click time).
 */
const BACKDROP_ARM_MS = 500;

/**
 * The controls over the photo. `arming`: just shown (the viewer opened, or a click brought them back)
 * and not clickable yet, so the second click of a double-click never presses a button that has
 * appeared under it.
 */
type ControlsState = 'shown' | 'hidden' | 'arming';

/** Marks the viewer's controls: a click on them (or the gaps between them) never closes it. */
const CONTROLS_ATTR = { 'data-viewer-controls': '' };

const CONTROL =
  'rounded-md border border-white/40 bg-black/50 px-3 py-2 text-sm font-medium hover:bg-black/70 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white';

/** How the shown image is coloured (`data-render` for E2E). */
type RenderKind = 'plain' | 'enhanced' | 'before';
type Shown = { readonly id: string; readonly full: boolean; readonly tone: string };
type Loaded = {
  readonly id: string;
  readonly state: 'ready' | 'error';
  readonly kind?: RenderKind;
  /** Device px of the screen-size bitmap (kept while a zoomed one replaces it). */
  readonly bitmap?: Box;
};
type Point = { readonly x: number; readonly y: number };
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

/** Part of the viewer under a press; `controls` (and the video) handle their own clicks. */
type Zone = 'controls' | 'photo' | 'backdrop';

/** The {@link Zone} of a press at `point`. */
function zoneAt(root: HTMLElement, target: EventTarget, point: Point): Zone {
  if (target instanceof Element && target.closest('[data-viewer-controls]') !== null) {
    return 'controls';
  }
  // Native video menus may be drawn outside the video box.
  if (target instanceof HTMLVideoElement) return 'controls';
  // Geometry, not `target`: the stage captures the pointer, so clicks on the photo target it too.
  const onMedia = [...root.querySelectorAll('canvas, video')].some((media) => {
    const box = media.getBoundingClientRect();
    const inside =
      point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom;
    return inside && box.width > 0;
  });
  return onMedia ? 'photo' : 'backdrop';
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
  /** `history.back()` is async: a second close before it lands must not leave the app. */
  const closing = useRef(false);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    const token = crypto.randomUUID();
    tokenRef.current = token;
    closing.current = false;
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
    if (closing.current) return;
    const token = tokenRef.current;
    if (token !== null && isViewerState(history.state, token)) {
      closing.current = true;
      history.back();
    } else onCloseRef.current();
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
 * swipe / arrow keys to the neighbours of `itemIds`, Esc / back / a click on the dimmed backdrop
 * around the photo closes. The photo takes the whole screen with the controls over it; a click on
 * the photo hides them, another click or any key brings them back. Focus is trapped while
 * open and restored on close; the page does not scroll behind it. Generic: the caller passes the
 * list (review slides, alternates, chapter photos, the Excluded bin); edits stay on those screens,
 * the viewer is for looking (owner 2026-12-17). With
 * `adjustFor` (slides) the photo is shown with its slide colour and the trip look through the slide
 * renderer, and a hold button «До/после» shows it with the identity colour (prd 3.20.7).
 */
export function PhotoViewer({
  itemIds,
  startIndex,
  actionsFor,
  clipFiles,
  soundtrack,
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
  /** Where a press started (null = on the controls, or too soon after opening). */
  const press = useRef<{ readonly point: Point; readonly zone: Zone } | null>(null);
  const [controls, setControls] = useState<ControlsState>('arming');
  useEffect(() => {
    if (controls !== 'arming') return;
    const timer = setTimeout(() => {
      setControls('shown');
    }, BACKDROP_ARM_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [controls]);
  const openedAtMs = useRef(0);
  useEffect(() => {
    openedAtMs.current = performance.now();
  }, []);
  const trapTab = useDialogFocus(rootRef);
  const requestClose = useHistoryClose(onClose);
  const stage = useElementSize(stageRef);

  const [pos, setPos] = useState(() => ({ id: itemIds[startIndex] ?? null, index: startIndex }));
  const found = pos.id === null ? -1 : itemIds.indexOf(pos.id);
  const index = found >= 0 ? found : Math.max(0, Math.min(pos.index, itemIds.length - 1));
  const activeId = itemIds[index] ?? null;
  const file = activeId === null ? undefined : clipFiles?.get(activeId);
  const clip = file && selectedClip(file);
  const musicRef = useRef<HTMLAudioElement>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const statusForMusic = loaded?.id === activeId ? loaded?.state : 'loading';
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!soundtrack || !playing || (!clip && statusForMusic === 'loading')) return;
    const timer = setTimeout(
      () => {
        const next = itemIds[index + 1];
        if (next) setPos({ id: next, index: index + 1 });
        else musicRef.current?.pause();
      },
      1000 * (clip ? clip.end - clip.start : 240 / soundtrack.bpm),
    );
    return () => clearTimeout(timer);
  }, [soundtrack, playing, clip, index, itemIds, statusForMusic]);
  const itemId = clip ? null : activeId;
  const [viewState, setViewState] = useState<{ id: string | null; view: ZoomView }>({
    id: null,
    view: FIT_VIEW,
  });
  const view = viewState.id === itemId ? viewState.view : FIT_VIEW;
  /** A zoomed photo shows its full-resolution decode, a fitted one the screen-size decode. */
  const fullFor = view.scale > 1 ? itemId : null;
  const zoomed = fullFor !== null;
  const status = loaded !== null && loaded.id === itemId ? loaded.state : 'loading';
  const [before, setBefore] = useState(false);

  const dpr = typeof devicePixelRatio === 'number' ? devicePixelRatio : 1;
  const item = itemId === null || service === null ? null : service.item(itemId);
  const decoded = loaded !== null && loaded.id === itemId ? (loaded.bitmap ?? null) : null;
  const fitted =
    item === null
      ? { width: 0, height: 0 }
      : pixelBox(fitBox(item.width, item.height, stage), decoded, dpr);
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
    const { overflow, paddingRight } = document.body.style;
    // The page stays visible behind the backdrop: keep it from shifting as its scrollbar goes.
    const scrollbarPx = innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = 'hidden';
    if (scrollbarPx > 0) document.body.style.paddingRight = `${String(scrollbarPx)}px`;
    return () => {
      document.body.style.overflow = overflow;
      document.body.style.paddingRight = paddingRight;
    };
  }, []);

  // Screen-size decode of the shown item (prd 3.11.5), also when the user zooms back out: the
  // full-resolution image squeezed into the fitted box by the browser is not as sharp.
  useEffect(() => {
    const canvas = canvasRef.current;
    const it = itemId === null || service === null ? null : service.item(itemId);
    if (canvas === null || service === null || it === null || stage.width === 0) return;
    const ctx = canvas.getContext('bitmaprenderer');
    const shown = shownRef.current;
    // While zoomed the full-resolution effect replaces the image and re-renders its colour.
    if (zoomed && shown?.id === it.id) return;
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
          if (c.signal.aborted || ctx === null || (zoomed && now?.id === it.id && now.full)) {
            bitmap.close();
            return;
          }
          const size = { width: bitmap.width, height: bitmap.height }; // read before the transfer
          ctx.transferFromImageBitmap(bitmap);
          shownRef.current = { id: it.id, full: false, tone };
          setLoaded({ id: it.id, state: 'ready', kind: shownKind, bitmap: size });
        },
        (error: unknown) => {
          if (!c.signal.aborted && failed(error)) setLoaded({ id: it.id, state: 'error' });
        },
      );
    return () => {
      c.abort();
    };
  }, [service, itemId, stage, dpr, tone, kind, zoomed]);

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
        setLoaded((prev) => ({
          id: fullFor,
          state: 'ready',
          kind,
          ...(prev?.id === fullFor && prev.bitmap !== undefined ? { bitmap: prev.bitmap } : {}),
        }));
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
    setViewState({ id: null, view: FIT_VIEW }); // coming back shows the photo fitted again
  };

  const setView = (next: ZoomView): void => {
    setViewState({ id: itemId, view: next });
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

  const onPressStart = (event: PointerEvent<HTMLDivElement>): void => {
    const point = { x: event.clientX, y: event.clientY };
    const armed = event.timeStamp - openedAtMs.current > BACKDROP_ARM_MS;
    const zone = zoneAt(event.currentTarget, event.target, point);
    press.current = armed && event.isPrimary && zone !== 'controls' ? { point, zone } : null;
  };

  /**
   * A click (not a swipe, pan or pinch) that starts and ends on the backdrop closes the viewer; one
   * on the photo hides or shows the controls (a double-click does both, so it changes nothing).
   */
  const onRootClick = (event: MouseEvent<HTMLDivElement>): void => {
    const start = press.current;
    press.current = null;
    const point = { x: event.clientX, y: event.clientY };
    if (start === null || start.zone !== zoneAt(event.currentTarget, event.target, point)) return;
    if (Math.hypot(point.x - start.point.x, point.y - start.point.y) > CLICK_SLOP_PX) return;
    if (start.zone === 'backdrop') {
      if (controls !== 'arming') requestClose(); // else: a press on a button not clickable yet
    } else setControls((now) => (now === 'hidden' ? 'arming' : 'hidden'));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    setControls('shown'); // keyboard users must see what is focused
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

  /** A clip keeps its place between the bars: its native controls must stay reachable. */
  const overlay = clip === undefined;
  const barsHidden = overlay && controls === 'hidden';
  const barsLive = controls === 'shown' || (!overlay && controls === 'hidden');
  const bar = `pointer-events-none relative z-10 transition-opacity ${
    barsHidden ? 'opacity-0' : ''
  } ${barsLive ? '[&_[data-viewer-controls]]:pointer-events-auto' : ''}`;

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={t('viewer.title')}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onPointerDownCapture={onPressStart}
      onClick={onRootClick}
      // The viewer is dark in both themes: undo the dark theme's remap of white (index.css).
      className="fixed inset-0 z-50 flex flex-col bg-black/80 text-white backdrop-blur-sm [--color-white:#ffffff]"
      data-testid="photo-viewer"
      data-item-id={itemId ?? ''}
      data-controls={barsHidden ? 'hidden' : 'shown'}
    >
      <div className={`flex items-center gap-2 p-2 ${bar}`}>
        <p
          {...CONTROLS_ATTR}
          className="mr-auto min-w-0 truncate rounded-md bg-black/50 px-2 py-1 text-sm"
          aria-live="polite"
          data-testid="viewer-position"
        >
          {t('viewer.position', { n: index + 1, total: itemIds.length })}
          {item !== null ? ` · ${item.fileName}` : ''}
        </p>
        <div {...CONTROLS_ATTR} className="flex shrink-0 items-center gap-2">
          {soundtrack && (
            <>
              <audio
                ref={musicRef}
                src={soundtrack.url}
                preload="auto"
                onPlaying={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onEnded={() => setPlaying(false)}
              />
              <button
                type="button"
                className={CONTROL}
                onClick={() => {
                  const player = musicRef.current;
                  if (!player) return;
                  if (playing) player.pause();
                  else {
                    setPos({ id: itemIds[0] ?? null, index: 0 });
                    player.currentTime = soundtrack.start;
                    void player.play().catch(() => setPlaying(false));
                  }
                }}
              >
                {playing ? 'Остановить' : 'С начала с музыкой'}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={requestClose}
            className={CONTROL}
            data-testid="viewer-close"
          >
            {t('viewer.close')}
          </button>
        </div>
      </div>
      <div
        ref={stageRef}
        className={`flex touch-none items-center justify-center overflow-hidden select-none ${
          overlay ? 'absolute inset-0' : 'relative min-h-0 flex-1 sm:px-12'
        }`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
      >
        <canvas
          ref={canvasRef}
          style={{
            display: clip ? 'none' : undefined,
            left: `${String(centredOffset(stage.width, fitted.width, dpr))}px`,
            top: `${String(centredOffset(stage.height, fitted.height, dpr))}px`,
            width: `${String(fitted.width)}px`,
            height: `${String(fitted.height)}px`,
            transform: `translate(${String(view.x)}px, ${String(view.y)}px) scale(${String(view.scale)})`,
          }}
          className="absolute max-w-none"
          data-testid="viewer-canvas"
          data-state={status}
          data-scale={view.scale}
          data-render={loaded?.id === itemId ? loaded.kind : undefined}
        />
        {file && clip && (
          <ClipPreview
            key={String(playing)}
            file={file}
            range={clip}
            autoplay={!soundtrack || playing}
          />
        )}
        {!clip && status === 'loading' && (
          <span className="absolute text-sm text-white/70">{t('viewer.loading')}</span>
        )}
        {!clip && status === 'error' && (
          <span role="alert" className="absolute text-sm text-red-300">
            {t('error.E_DECODE_FAILED')}
          </span>
        )}
      </div>
      <div className={`mt-auto flex flex-wrap items-center justify-center gap-2 p-2 ${bar}`}>
        <div {...CONTROLS_ATTR} className="flex flex-wrap items-center justify-center gap-2">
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
          <div {...CONTROLS_ATTR} className="flex flex-wrap justify-center gap-2">
            {actions.map((action) => (
              <button
                key={action.id}
                type="button"
                onClick={action.onSelect}
                className={CONTROL}
                data-testid={`viewer-action-${action.id}`}
              >
                {action.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
