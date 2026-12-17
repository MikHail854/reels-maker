/**
 * Orientation geometry, applied exactly once (prd 2.2, reels-media-pipeline §0): EXIF
 * `Orientation` 1–8 (for EXIF thumbnails, which carry no EXIF of their own) and the HEIF transform
 * properties `clap` / `irot` / `imir` in `ipma` order (for the WebCodecs HEIC path; libheif and
 * native decoders apply them themselves). Everything is reduced to one affine matrix plus a source
 * crop, so a single canvas `drawImage` produces the upright image.
 */
import { AppError } from '@trip-pack/core';

import { malformed } from './bytes';
import type { HeifProperty } from './heifMeta';

/** Canvas affine `[a, b, c, d, e, f]`: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Affine = readonly [number, number, number, number, number, number];

/** Axis-aligned rectangle in source pixels. */
export type Rect = {
  readonly x: number;
  readonly y: number;
  readonly widthPx: number;
  readonly heightPx: number;
};

/** Source → upright output mapping. */
export type OrientationPlan = {
  /** Output size (after transforms), source pixel units. */
  readonly widthPx: number;
  readonly heightPx: number;
  /** Maps source coordinates to output coordinates. */
  readonly matrix: Affine;
  /** Part of the source that is visible (clean aperture); the whole source without `clap`. */
  readonly crop: Rect;
};

const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

/** `outer ∘ inner`: applies `inner` first. */
export function compose(outer: Affine, inner: Affine): Affine {
  const [a, b, c, d, e, f] = outer;
  const [A, B, C, D, E, F] = inner;
  return [
    a * A + c * B,
    b * A + d * B,
    a * C + c * D,
    b * C + d * D,
    a * E + c * F + e,
    b * E + d * F + f,
  ];
}

function invert(m: Affine): Affine {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

function apply(m: Affine, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

/**
 * EXIF Orientation (1–8) of a `w × h` stored image as an affine; values outside 1–8 → identity.
 * 2 mirror ↔, 3 rotate 180°, 4 mirror ↕, 5 transpose, 6 rotate 90° CW, 7 transverse, 8 rotate 90° CCW.
 */
export function exifOrientationPlan(orientation: number, w: number, h: number): OrientationPlan {
  const table: Record<number, Affine> = {
    2: [-1, 0, 0, 1, w, 0],
    3: [-1, 0, 0, -1, w, h],
    4: [1, 0, 0, -1, 0, h],
    5: [0, 1, 1, 0, 0, 0],
    6: [0, 1, -1, 0, h, 0],
    7: [0, -1, -1, 0, h, w],
    8: [0, -1, 1, 0, 0, w],
  };
  const swap = orientation >= 5 && orientation <= 8;
  return {
    widthPx: swap ? h : w,
    heightPx: swap ? w : h,
    matrix: table[orientation] ?? IDENTITY,
    crop: { x: 0, y: 0, widthPx: w, heightPx: h },
  };
}

/** Clean-aperture rectangle in the current image (libheif rounding: left/top floored). */
function clapRect(p: HeifProperty & { type: 'clap' }, w: number, h: number): Rect {
  if (p.widthD === 0 || p.heightD === 0 || p.horizOffD === 0 || p.vertOffD === 0) {
    malformed('clap zero denominator');
  }
  const cw = Math.round(p.widthN / p.widthD);
  const ch = Math.round(p.heightN / p.heightD);
  const x = Math.floor(p.horizOffN / p.horizOffD + (w - 1) / 2 - (cw - 1) / 2);
  const y = Math.floor(p.vertOffN / p.vertOffD + (h - 1) / 2 - (ch - 1) / 2);
  if (cw <= 0 || ch <= 0 || x < 0 || y < 0 || x + cw > w || y + ch > h)
    malformed('clap out of range');
  return { x, y, widthPx: cw, heightPx: ch };
}

function rotation(ccwDeg: number, w: number, h: number): { m: Affine; swap: boolean } {
  switch (ccwDeg) {
    case 90:
      return { m: [0, -1, 1, 0, 0, w], swap: true };
    case 180:
      return { m: [-1, 0, 0, -1, w, h], swap: false };
    case 270:
      return { m: [0, 1, -1, 0, h, 0], swap: true };
    default:
      return { m: IDENTITY, swap: false };
  }
}

/** Maps a rect given in current coordinates back to source coordinates (bounding box). */
function toSource(matrix: Affine, r: Rect): Rect {
  const inv = invert(matrix);
  const [x0, y0] = apply(inv, r.x, r.y);
  const [x1, y1] = apply(inv, r.x + r.widthPx, r.y + r.heightPx);
  const x = Math.round(Math.min(x0, x1));
  const y = Math.round(Math.min(y0, y1));
  return { x, y, widthPx: Math.round(Math.abs(x1 - x0)), heightPx: Math.round(Math.abs(y1 - y0)) };
}

/**
 * Applies the HEIF transform properties (`clap`, `irot`, `imir`) of an item in `ipma` order to a
 * `w × h` source image (ISO/IEC 23008-12 §6.5.10–6.5.12; mirror axis as in libheif).
 *
 * @throws AppError `E_DECODE_FAILED` for an invalid `clap`
 */
export function heifTransformPlan(
  props: ReadonlyArray<HeifProperty>,
  w: number,
  h: number,
): OrientationPlan {
  let matrix = IDENTITY;
  let crop: Rect = { x: 0, y: 0, widthPx: w, heightPx: h };
  let cw = w;
  let ch = h;
  for (const p of props) {
    if (p.type === 'clap') {
      const r = clapRect(p, cw, ch);
      crop = toSource(matrix, r);
      matrix = compose([1, 0, 0, 1, -r.x, -r.y], matrix);
      cw = r.widthPx;
      ch = r.heightPx;
    } else if (p.type === 'irot') {
      const { m, swap } = rotation(p.ccwDeg, cw, ch);
      matrix = compose(m, matrix);
      if (swap) [cw, ch] = [ch, cw];
    } else if (p.type === 'imir') {
      const m: Affine = p.axis === 0 ? [1, 0, 0, -1, 0, ch] : [-1, 0, 0, 1, cw, 0];
      matrix = compose(m, matrix);
    }
  }
  return { widthPx: cw, heightPx: ch, matrix, crop };
}

/** Scale that brings the long side to ≤ `longSidePx` (never upscales). */
export function downscaleFactor(widthPx: number, heightPx: number, longSidePx: number): number {
  return Math.min(1, longSidePx / Math.max(widthPx, heightPx));
}

/** Output size at `scale`, at least 1 px per side. */
export function scaledSize(
  widthPx: number,
  heightPx: number,
  scale: number,
): { widthPx: number; heightPx: number } {
  return {
    widthPx: Math.max(1, Math.round(widthPx * scale)),
    heightPx: Math.max(1, Math.round(heightPx * scale)),
  };
}

/**
 * Draws `source` (a `srcScale`-scaled rendition of the plan's source) upright into a new canvas
 * scaled by `outScale` relative to the plan's source units. One `setTransform` + one `drawImage`.
 * `srcScaleY` (default `srcScale`): the vertical scale when rounding made the two axes differ.
 */
export function drawOriented(
  source: CanvasImageSource,
  plan: OrientationPlan,
  srcScale: number,
  outScale: number,
  srcScaleY = srcScale,
): OffscreenCanvas {
  const size = scaledSize(plan.widthPx, plan.heightPx, outScale);
  const canvas = new OffscreenCanvas(size.widthPx, size.heightPx);
  const ctx = context2d(canvas);
  ctx.imageSmoothingQuality = 'medium';
  // output = S_out · M · S_src⁻¹ · stage
  const toOut = compose(
    [size.widthPx / plan.widthPx, 0, 0, size.heightPx / plan.heightPx, 0, 0],
    compose(plan.matrix, [1 / srcScale, 0, 0, 1 / srcScaleY, 0, 0]),
  );
  ctx.setTransform(...toOut);
  const { x, y, widthPx, heightPx } = plan.crop;
  ctx.drawImage(
    source,
    x * srcScale,
    y * srcScaleY,
    widthPx * srcScale,
    heightPx * srcScaleY,
    x * srcScale,
    y * srcScaleY,
    widthPx * srcScale,
    heightPx * srcScaleY,
  );
  return canvas;
}

/**
 * 2D context of an OffscreenCanvas. A null context means the browser could not allocate the
 * canvas backing store.
 *
 * @throws AppError `E_OUT_OF_MEMORY` when the context cannot be created
 */
export function context2d(canvas: OffscreenCanvas): OffscreenCanvasRenderingContext2D {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new AppError('E_OUT_OF_MEMORY', '2D canvas context unavailable');
  return ctx;
}
