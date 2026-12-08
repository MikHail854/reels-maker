import type { Rect } from '@trip-pack/core';

import {
  BLUR_MAX_RADIUS_TAPS,
  BLUR_REDUCED_SIGMA_PX,
  BLUR_REFERENCE_WIDTH_PX,
  BLUR_SIGMA_PX_AT_REFERENCE,
  LOCAL_TONE_BASE_DIVISOR,
  LOCAL_TONE_BASE_MAX_LONG_SIDE_PX,
  LOCAL_TONE_BASE_MIN_LONG_SIDE_PX,
  LOCAL_TONE_BASE_SIGMA_SHARE,
  LOCAL_TONE_BASE_SIZE_STEP_PX,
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

/**
 * Size and per-axis σ (texels) of the low-resolution luma base of the local tone step
 * (prd 3.20.6). The texture size is rounded up to {@link LOCAL_TONE_BASE_SIZE_STEP_PX} so export
 * slides of slightly different sizes reuse one render target pair; the whole frame is still mapped
 * onto it (uv 0..1), so the texels are not square and σ is given per axis.
 */
export type BasePlan = {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly sigmaXPx: number;
  readonly sigmaYPx: number;
};

/**
 * Luma base plan (prd 3.20.6) for a source of `sourceWidthPx × sourceHeightPx` drawn at
 * `outputPxPerSourcePx` output pixels per source pixel: the whole source frame at 1/16 of that
 * resolution (long side clamped to [{@link LOCAL_TONE_BASE_MIN_LONG_SIDE_PX},
 * {@link LOCAL_TONE_BASE_MAX_LONG_SIDE_PX}]), σ = 2 % of the long side (in frame units, converted
 * to texels per axis and capped to the blur kernel), texture size rounded up to a multiple of
 * {@link LOCAL_TONE_BASE_SIZE_STEP_PX}. Normalized to the
 * frame the base is the same at every output size, so preview, viewer and export agree (only its
 * sampling resolution scales). The base covers the whole frame (not just the crop) so a photo gets
 * the same local tone in its slide and in the full-frame viewer (prd 3.20.7).
 */
export function basePlan(
  sourceWidthPx: number,
  sourceHeightPx: number,
  outputPxPerSourcePx: number,
): BasePlan {
  const sourceLong = Math.max(sourceWidthPx, sourceHeightPx);
  const scaledLong = Math.round((sourceLong * outputPxPerSourcePx) / LOCAL_TONE_BASE_DIVISOR);
  const longPx = Math.min(
    LOCAL_TONE_BASE_MAX_LONG_SIDE_PX,
    Math.max(LOCAL_TONE_BASE_MIN_LONG_SIDE_PX, scaledLong),
  );
  const k = longPx / sourceLong; // base texels per source px before rounding
  const roundUp = (px: number): number =>
    Math.ceil(Math.max(1, px) / LOCAL_TONE_BASE_SIZE_STEP_PX) * LOCAL_TONE_BASE_SIZE_STEP_PX;
  const widthPx = roundUp(sourceWidthPx * k);
  const heightPx = roundUp(sourceHeightPx * k);
  const sigmaSourcePx = LOCAL_TONE_BASE_SIGMA_SHARE * sourceLong;
  const maxSigma = BLUR_MAX_RADIUS_TAPS / 3;
  return {
    widthPx,
    heightPx,
    sigmaXPx: Math.min(maxSigma, (sigmaSourcePx * widthPx) / sourceWidthPx),
    sigmaYPx: Math.min(maxSigma, (sigmaSourcePx * heightPx) / sourceHeightPx),
  };
}
