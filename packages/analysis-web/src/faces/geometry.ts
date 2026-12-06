/**
 * Face box math (pure): pixel boxes from the detector → normalized {@link Rect}s in the oriented
 * frame (prd 2.2; prd 3.3.5 and 3.8 use them), and the enlarged square crop for the Landmarker.
 */
import type { Rect } from '@trip-pack/core';

import { FACE_CROP_EXPAND } from './constants';

/** Axis-aligned box in pixels of the analyzed image (top-left origin). */
export type PixelBox = {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * Clips `box` to the `widthPx`×`heightPx` image; null when nothing (or a non-finite box) is left.
 * Detectors return boxes that stick out of the frame for faces at the border.
 */
export function clipBox(box: PixelBox, widthPx: number, heightPx: number): PixelBox | null {
  const values = [box.x, box.y, box.w, box.h];
  if (!values.every(Number.isFinite) || widthPx <= 0 || heightPx <= 0) return null;
  const x0 = clamp(box.x, 0, widthPx);
  const y0 = clamp(box.y, 0, heightPx);
  const x1 = clamp(box.x + box.w, 0, widthPx);
  const y1 = clamp(box.y + box.h, 0, heightPx);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Normalized rect (0..1 of the image size) of a box already clipped to the image (prd 2.2: `Rect`
 * in oriented source coordinates; the analyzed bitmap is upright, so no rotation is needed).
 */
export function normalizeBox(box: PixelBox, widthPx: number, heightPx: number): Rect {
  const x = clamp(box.x / widthPx, 0, 1);
  const y = clamp(box.y / heightPx, 0, 1);
  return {
    x,
    y,
    w: clamp(box.w / widthPx, 0, 1 - x),
    h: clamp(box.h / heightPx, 0, 1 - y),
  };
}

/**
 * Square Landmarker crop around a face: side = `expand` × the longer box side (capped by the
 * shorter image side), centered on the box and shifted to stay inside the image.
 */
export function faceCrop(
  box: PixelBox,
  widthPx: number,
  heightPx: number,
  expand: number = FACE_CROP_EXPAND,
): PixelBox {
  const side = Math.min(expand * Math.max(box.w, box.h), widthPx, heightPx);
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  return {
    x: clamp(cx - side / 2, 0, widthPx - side),
    y: clamp(cy - side / 2, 0, heightPx - side),
    w: side,
    h: side,
  };
}
