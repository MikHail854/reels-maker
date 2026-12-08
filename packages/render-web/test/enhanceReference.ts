import { LUMA_WEIGHTS, type SlideColor } from '@trip-pack/core';

import type { Rgb } from './helpers';

/** RGB, sRGB-encoded, normalized 0..1 (unclamped intermediate values allowed). */
export type Rgb01 = readonly [number, number, number];

const map = (c: Rgb01, f: (v: number, i: number) => number): Rgb01 =>
  [f(c[0], 0), f(c[1], 1), f(c[2], 2)] as const;

const srgbToLinear = (v: number): number =>
  v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
const linearToSrgb = (v: number): number =>
  v <= 0.0031308 ? v * 12.92 : 1.055 * Math.max(v, 0) ** (1 / 2.4) - 0.055;
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** Rec.709 luma (core LUMA_WEIGHTS). */
export function luma(c: Rgb01): number {
  return c[0] * LUMA_WEIGHTS[0] + c[1] * LUMA_WEIGHTS[1] + c[2] * LUMA_WEIGHTS[2];
}

/** prd 3.20.6 up to gamma: WB gains in linear light, levels, gamma. */
export function preTone(c: Rgb01, color: SlideColor): Rgb01 {
  return map(c, (v, i) => {
    const wb = linearToSrgb(srgbToLinear(v) * (color.wbGain[i] ?? 1));
    const leveled = Math.max(0, (wb - color.black) / (color.white - color.black));
    return leveled <= 0 ? 0 : leveled ** color.gamma;
  });
}

/** prd 3.20.6 local tone with base luma `base`. */
export function localTone(c: Rgb01, color: SlideColor, base: number): Rgb01 {
  const y = luma(c);
  const ev =
    1.5 * color.shadows * (1 - smoothstep(0, 0.5, base)) -
    color.highlights * smoothstep(0.5, 1, base);
  const k = (y * 2 ** ev) / Math.max(y, 1e-4);
  return map(c, (v) => v * k);
}

/** prd 3.20.6 normalized logistic S-curve, slope 6, centred at `pivot`. */
export function sCurve(x: number, pivot: number): number {
  const l = (v: number): number => 1 / (1 + Math.exp(-6 * (v - pivot)));
  return (l(x) - l(0)) / (l(1) - l(0));
}

/** True when the colour falls in the prd 3.20.6 skin box (BT.601 full-range YCbCr, 0..255). */
export function isSkin(c: Rgb01): boolean {
  const [r, g, b] = map(c, (v) => Math.min(1, Math.max(0, v)) * 255);
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173;
}

/** prd 3.20.6 vibrance (sat of the clamped colour, skin weight 0.3). */
export function vibrance(c: Rgb01, amount: number): Rgb01 {
  const y = luma(c);
  const s = map(c, (v) => Math.min(1, Math.max(0, v)));
  const sat = Math.max(...s) - Math.min(...s);
  const k = 1 + amount * (1 - sat) * (isSkin(c) ? 0.3 : 1);
  return map(c, (v) => y + (v - y) * k);
}

/**
 * CPU reference of the whole prd 3.20.6 colour step (before the look LUT) for an 8-bit sRGB input
 * and a known base luma `base` (e.g. a flat patch: the luma of its own pre-toned colour).
 */
export function enhancePixel(rgb: Rgb, color: SlideColor, base: number): Rgb01 {
  let c = preTone(
    map([rgb[0], rgb[1], rgb[2]], (v) => v / 255),
    color,
  );
  c = localTone(c, color, base);
  c = map(c, (v) => v + (sCurve(v, color.pivot) - v) * color.contrast);
  c = vibrance(c, color.vibrance);
  return map(c, (v) => Math.min(1, Math.max(0, v)));
}

/** Base luma of a flat patch of `rgb`: the luma of its pre-toned colour. */
export function flatBase(rgb: Rgb, color: SlideColor): number {
  return luma(
    preTone(
      map([rgb[0], rgb[1], rgb[2]], (v) => v / 255),
      color,
    ),
  );
}

/** {@link enhancePixel} of a flat patch (base = its own luma), rounded to 8 bit. */
export function expectedFlat(rgb: Rgb, color: SlideColor): Rgb {
  const out = enhancePixel(rgb, color, flatBase(rgb, color));
  return map(out, (v) => Math.round(v * 255));
}
