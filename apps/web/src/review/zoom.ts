/**
 * Pure zoom/pan math of the full-screen preview (prd 3.11.5): the image is fitted into the stage
 * ("scale 1"), zoomed around a point up to 100 % pixels (one source pixel per device pixel) and
 * panned within its bounds. Coordinates are CSS px; `x`/`y` translate the image centre from the
 * stage centre.
 */

/** Current zoom state; `scale` 1 = fitted. */
export type ZoomView = { readonly scale: number; readonly x: number; readonly y: number };

/** CSS size. */
export type Box = { readonly width: number; readonly height: number };

/** Fitted, centred. */
export const FIT_VIEW: ZoomView = Object.freeze({ scale: 1, x: 0, y: 0 });

/** Swipe distance (CSS px) that moves to a neighbour (engineering value). */
export const SWIPE_THRESHOLD_PX = 50;

/** Zoom step of the keyboard / buttons. */
export const ZOOM_STEP = 1.5;

/**
 * Fitted CSS size of a `imageW`×`imageH` source in `stage` ("contain"); never larger than the
 * source in CSS px, so small photos are not blown up.
 */
export function fitBox(imageW: number, imageH: number, stage: Box): Box {
  if (imageW <= 0 || imageH <= 0 || stage.width <= 0 || stage.height <= 0) {
    return { width: 0, height: 0 };
  }
  const k = Math.min(stage.width / imageW, stage.height / imageH, 1);
  return { width: imageW * k, height: imageH * k };
}

/** Largest zoom: one source pixel per device pixel (prd 3.11.5 "100 % pixels"); at least 1. */
export function maxZoom(imageW: number, fitted: Box, devicePixelRatio: number): number {
  if (fitted.width <= 0) return 1;
  return Math.max(1, imageW / (fitted.width * Math.max(1, devicePixelRatio)));
}

function clampAxis(offset: number, fittedPx: number, scale: number, stagePx: number): number {
  const limit = Math.max(0, (fittedPx * scale - stagePx) / 2);
  return Math.min(limit, Math.max(-limit, offset));
}

/** Clamps scale to [1, max] and the pan so the image never leaves the stage needlessly. */
export function clampView(view: ZoomView, fitted: Box, stage: Box, max: number): ZoomView {
  const scale = Math.min(max, Math.max(1, view.scale));
  if (scale === 1) return FIT_VIEW;
  return {
    scale,
    x: clampAxis(view.x, fitted.width, scale, stage.width),
    y: clampAxis(view.y, fitted.height, scale, stage.height),
  };
}

/**
 * Zooms by `factor` keeping the point (`px`, `py`, relative to the stage centre) still — wheel,
 * pinch midpoint, double click; the result is clamped.
 */
export function zoomAt(
  view: ZoomView,
  factor: number,
  px: number,
  py: number,
  fitted: Box,
  stage: Box,
  max: number,
): ZoomView {
  const scale = Math.min(max, Math.max(1, view.scale * factor));
  const k = scale / view.scale;
  const next = { scale, x: px - (px - view.x) * k, y: py - (py - view.y) * k };
  return clampView(next, fitted, stage, max);
}

/** Neighbour step of a horizontal swipe: +1 next (swipe left), −1 previous, 0 none. */
export function swipeStep(dx: number, dy: number, thresholdPx = SWIPE_THRESHOLD_PX): -1 | 0 | 1 {
  if (Math.abs(dx) < thresholdPx || Math.abs(dx) <= Math.abs(dy)) return 0;
  return dx < 0 ? 1 : -1;
}

/**
 * Size to decode the original at for a stage (prd 3.11.5: screen size, not the 512 px tier):
 * the fitted size in device pixels, never above the source.
 */
export function screenDecodeSize(
  imageW: number,
  imageH: number,
  stage: Box,
  devicePixelRatio: number,
): { readonly widthPx: number; readonly heightPx: number } {
  const dpr = Math.max(1, devicePixelRatio);
  const k = Math.min(1, (stage.width * dpr) / imageW, (stage.height * dpr) / imageH);
  return {
    widthPx: Math.max(1, Math.round(imageW * k)),
    heightPx: Math.max(1, Math.round(imageH * k)),
  };
}

/**
 * Largest difference (device px) between the ideal fitted size and the decoded bitmap that is still
 * rounding: the decode gets one rounded axis and the browser rounds the derived one up, so a long
 * side is off by up to 1 + aspect / 2 (3 px covers aspects up to 4:1).
 */
const BITMAP_ROUNDING_PX = 3;

/**
 * `fitted` (CSS px) on whole device pixels. A fractional size (708.75 px) makes the browser resample
 * an image decoded for the screen once more, which visibly softens it; so the box takes exactly the
 * size of the decoded `bitmap` when that is the same size up to rounding.
 */
export function pixelBox(fitted: Box, bitmap: Box | null, devicePixelRatio: number): Box {
  const dpr = Math.max(1, devicePixelRatio);
  const axis = (css: number, decodedPx: number | undefined): number => {
    const px = css * dpr;
    const whole =
      decodedPx !== undefined && Math.abs(decodedPx - px) <= BITMAP_ROUNDING_PX
        ? decodedPx
        : Math.round(px);
    return whole / dpr;
  };
  return {
    width: axis(fitted.width, bitmap?.width),
    height: axis(fitted.height, bitmap?.height),
  };
}

/** Offset (CSS px) that centres `size` in `stage`, on a whole device pixel (see {@link pixelBox}). */
export function centredOffset(stagePx: number, sizePx: number, devicePixelRatio: number): number {
  const dpr = Math.max(1, devicePixelRatio);
  return Math.round(((stagePx - sizePx) / 2) * dpr) / dpr;
}
