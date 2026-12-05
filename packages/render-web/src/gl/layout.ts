import type { Rect } from '@trip-pack/core';

import {
  BLUR_REDUCED_SIGMA_PX,
  BLUR_REFERENCE_WIDTH_PX,
  BLUR_SIGMA_PX_AT_REFERENCE,
} from '../constants';

/** The whole output / source frame. */
export const UNIT_RECT: Rect = Object.freeze({ x: 0, y: 0, w: 1, h: 1 });

/**
 * Centered rect (normalized to the frame) of the largest window with aspect `windowAspect` inside a
 * frame of aspect `frameAspect` (aspect = width / height).
 */
export function centeredWindow(frameAspect: number, windowAspect: number): Rect {
  if (frameAspect > windowAspect) {
    const w = windowAspect / frameAspect;
    return { x: (1 - w) / 2, y: 0, w, h: 1 };
  }
  const h = frameAspect / windowAspect;
  return { x: 0, y: (1 - h) / 2, w: 1, h };
}

/**
 * Where the whole image goes in a `fit` slide (prd 3.8.5), normalized to the output: scaled to the
 * output width and centered vertically. An image taller than the output (only possible through a
 * user `fit` override, prd 3.11.2) is scaled to the output height instead so it is never cut.
 */
export function fitForegroundRect(imageAspect: number, outputAspect: number): Rect {
  if (imageAspect >= outputAspect) {
    const h = outputAspect / imageAspect;
    return { x: 0, y: (1 - h) / 2, w: 1, h };
  }
  const w = imageAspect / outputAspect;
  return { x: (1 - w) / 2, y: 0, w, h: 1 };
}

/** Maps `inner` (normalized to `outer`) into the coordinates `outer` is normalized to. */
export function nestRect(outer: Rect, inner: Rect): Rect {
  return {
    x: outer.x + inner.x * outer.w,
    y: outer.y + inner.y * outer.h,
    w: inner.w * outer.w,
    h: inner.h * outer.h,
  };
}

/** Size and σ of the reduced-resolution background blur of a `fit` slide. */
export type BlurPlan = {
  readonly widthPx: number;
  readonly heightPx: number;
  /** σ in px of the reduced texture. */
  readonly sigmaPx: number;
};

/**
 * Blur plan for an output size (prd 3.8.5): σ = 40 px at 1080 px width, scaled linearly with the
 * output width; the blur runs at a reduced resolution where σ ≈ {@link BLUR_REDUCED_SIGMA_PX}
 * (never upscaled), so preview and export look the same.
 */
export function blurPlan(outWidthPx: number, outHeightPx: number): BlurPlan {
  const sigmaOut = (BLUR_SIGMA_PX_AT_REFERENCE * outWidthPx) / BLUR_REFERENCE_WIDTH_PX;
  const scale = Math.min(1, BLUR_REDUCED_SIGMA_PX / sigmaOut);
  const widthPx = Math.max(1, Math.round(outWidthPx * scale));
  const heightPx = Math.max(1, Math.round(outHeightPx * scale));
  return { widthPx, heightPx, sigmaPx: (sigmaOut * widthPx) / outWidthPx };
}
