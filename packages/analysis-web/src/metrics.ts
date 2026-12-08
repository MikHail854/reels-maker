/**
 * Classic pixel metrics on RGBA buffers (prd 2.2, 3.2.1, 3.2.2, 3.3, 3.5). Pure math, no DOM: the
 * worker (`metrics.worker.ts`) turns bitmaps into pixels, tests feed synthetic buffers.
 *
 * Ported from the T3 spike (`spikes/ml/src/imageMetrics.ts`). The near-dup Hamming threshold
 * (prd 3.4) was calibrated on the spike's dHash, so {@link dHash} keeps it bit-for-bit:
 * - input: the tier-1 image (≤ 256 px long side) drawn onto a 9×8 canvas, aspect ignored,
 *   `imageSmoothingQuality = 'high'` (done by the worker, {@link DHASH_WIDTH}×{@link DHASH_HEIGHT});
 * - luma: Rec.709 ({@link LUMA_R}, {@link LUMA_G}, {@link LUMA_B}) on 0..255 sRGB values;
 * - bit = 1 when a pixel is strictly brighter than its right neighbour (8 comparisons per row);
 * - bit order: row-major, the first comparison (row 0, columns 0/1) is the most significant bit 63.
 *
 * Alpha is ignored everywhere (canvas readback is unpremultiplied; photos are opaque).
 */
import { AppError, HIST_BINS, LUMA_WEIGHTS, type Tone, TONE_HIST_BINS } from '@trip-pack/core';

/** An RGBA8 image: `data.length === width × height × 4`, row-major. */
export type RgbaImage = {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
};

/** Tier-1 classic metrics (prd 3.2.1). */
export type Tier1Metrics = {
  /** 64-bit difference hash, unsigned. */
  readonly dHash: bigint;
  /** Normalized 4×4×4 RGB histogram, {@link HIST_BINS} bins, sums to 1. */
  readonly hist: Float32Array;
};

/** Tier-2 classic metrics (prd 3.2.2). */
export type Tier2Metrics = {
  /** Raw variance of the Laplacian of luma (0..255 scale); normalized per trip in core (prd 3.3). */
  readonly sharpness: number;
  /**
   * Max over a {@link SHARPNESS_TILE_GRID}² tile grid of the per-tile Laplacian variance of luma
   * (prd 3.15.1): sharpness of the sharpest region, ≥ 0.
   */
  readonly sharpnessTileMax: number;
  /** Exposure quality 0..1 (prd 3.5). */
  readonly exposure: number;
  /** Colorfulness 0..1, Hasler–Süsstrunk `min(1, M / 100)` (prd 3.5). */
  readonly colorfulness: number;
  /** Luma histogram + mid-tone mean (prd 3.20.1). */
  readonly tone: Tone;
};

// --- constants (prd 3.2.1, 3.5; spike T3 definitions) ---

/** dHash input width: 8 horizontal gradients per row need 9 columns. */
export const DHASH_WIDTH = 9; // prd 3.2.1
/** dHash input height: 8 rows × 8 bits = 64 bits. */
export const DHASH_HEIGHT = 8; // prd 3.2.1
/**
 * Rec.709 luma weights (spike T3; used for dHash, sharpness, exposure and tone). Taken from core
 * `LUMA_WEIGHTS` so the analysis and the slide color math share one definition (prd 3.20.1).
 */
export const LUMA_R = LUMA_WEIGHTS[0];
export const LUMA_G = LUMA_WEIGHTS[1];
export const LUMA_B = LUMA_WEIGHTS[2];
/** Lowest luma (0..1, inclusive) of a pixel counted in `tone.midMean`. */
export const TONE_MID_LUMA_MIN = 0.1; // prd 3.20.1
/** Highest luma (0..1, inclusive) of a pixel counted in `tone.midMean`. */
export const TONE_MID_LUMA_MAX = 0.9; // prd 3.20.1
/** Tiles per side of the `sharpnessTileMax` grid (4 × 4 tiles). */
export const SHARPNESS_TILE_GRID = 4; // prd 3.15.1
/** Pixels with luma ≤ this (0..255) count as clipped shadows in `clippedFraction` (spike T3). */
export const CLIP_LOW_LUMA = 2; // prd 3.5
/** Pixels with luma ≥ this (0..255) count as clipped highlights in `clippedFraction` (spike T3). */
export const CLIP_HIGH_LUMA = 253; // prd 3.5
/** Ideal mean luma (0..1) of the exposure formula. */
export const EXPOSURE_TARGET_LUMA = 0.45; // prd 3.5
/** Distance from the target mean luma at which the exposure term reaches 0. */
export const EXPOSURE_LUMA_RANGE = 0.55; // prd 3.5
/** Hasler–Süsstrunk weight of the mean term: `M = σ_rgyb + 0.3 · μ_rgyb`. */
export const COLORFULNESS_MEAN_WEIGHT = 0.3; // prd 3.5
/** `colorfulness = min(1, M / COLORFULNESS_SCALE)`. */
export const COLORFULNESS_SCALE = 100; // prd 3.5
/** Histogram levels per channel (4×4×4 = {@link HIST_BINS}); a channel bin is `value >> 6`. */
const HIST_LEVEL_SHIFT = 6; // prd 2.2

const luma = (r: number, g: number, b: number): number => LUMA_R * r + LUMA_G * g + LUMA_B * b;

/**
 * Validates the buffer shape.
 *
 * @throws AppError `E_INTERNAL` when sizes are not positive integers or `data` has another length
 */
function assertRgba(img: RgbaImage): void {
  const { width, height, data } = img;
  const ok =
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width > 0 &&
    height > 0 &&
    data.length === width * height * 4;
  if (!ok) {
    throw new AppError('E_INTERNAL', 'Malformed RGBA image', {
      details: { width, height, length: data.length },
    });
  }
}

/** Rec.709 luma plane (0..255) of `img`. */
function lumaPlane(img: RgbaImage): Float32Array {
  const d = img.data;
  const n = img.width * img.height;
  const y = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    y[p] = luma(d[i] ?? 0, d[i + 1] ?? 0, d[i + 2] ?? 0);
  }
  return y;
}

/**
 * 64-bit difference hash of a 9×8 image (prd 3.2.1); see the module doc for the exact definition.
 *
 * @throws AppError `E_INTERNAL` when `img` is not 9×8 or malformed
 */
export function dHash(img: RgbaImage): bigint {
  assertRgba(img);
  if (img.width !== DHASH_WIDTH || img.height !== DHASH_HEIGHT) {
    throw new AppError('E_INTERNAL', 'dHash expects a 9×8 image', {
      details: { width: img.width, height: img.height },
    });
  }
  const y = lumaPlane(img);
  let hi = 0; // rows 0..3 → bits 63..32
  let lo = 0; // rows 4..7 → bits 31..0
  for (let row = 0; row < DHASH_HEIGHT; row++) {
    for (let x = 0; x < DHASH_WIDTH - 1; x++) {
      const p = row * DHASH_WIDTH + x;
      const bit = (y[p] ?? 0) > (y[p + 1] ?? 0) ? 1 : 0;
      if (row < DHASH_HEIGHT / 2) hi = hi * 2 + bit;
      else lo = lo * 2 + bit;
    }
  }
  return (BigInt(hi) << 32n) | BigInt(lo);
}

/**
 * Normalized 4×4×4 RGB histogram (prd 2.2 `hist`, prd 3.2.1): bin = `(r>>6)·16 + (g>>6)·4 + (b>>6)`,
 * value = pixel share, so the bins sum to 1.
 *
 * @throws AppError `E_INTERNAL` when `img` is malformed
 */
export function hist64(img: RgbaImage): Float32Array {
  assertRgba(img);
  const counts = new Uint32Array(HIST_BINS);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const bin =
      ((d[i] ?? 0) >> HIST_LEVEL_SHIFT) * 16 +
      ((d[i + 1] ?? 0) >> HIST_LEVEL_SHIFT) * 4 +
      ((d[i + 2] ?? 0) >> HIST_LEVEL_SHIFT);
    counts[bin] = (counts[bin] ?? 0) + 1;
  }
  const n = img.width * img.height;
  return Float32Array.from(counts, (c) => c / n);
}

/** Half-open pixel rectangle `[x0, x1) × [y0, y1)`. */
type PixelRect = {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
};

/**
 * Population variance of the 4-neighbour Laplacian over the pixels of `rect` whose 4 neighbours
 * are inside the image; `null` when fewer than `minPixels` such pixels exist.
 */
function laplacianVarianceIn(
  y: Float32Array,
  w: number,
  h: number,
  rect: PixelRect,
  minPixels: number,
): number | null {
  let sum = 0;
  let sum2 = 0;
  let n = 0;
  for (let row = Math.max(1, rect.y0); row < Math.min(h - 1, rect.y1); row++) {
    for (let x = Math.max(1, rect.x0); x < Math.min(w - 1, rect.x1); x++) {
      const p = row * w + x;
      const lap =
        (y[p - 1] ?? 0) + (y[p + 1] ?? 0) + (y[p - w] ?? 0) + (y[p + w] ?? 0) - 4 * (y[p] ?? 0);
      sum += lap;
      sum2 += lap * lap;
      n++;
    }
  }
  if (n === 0 || n < minPixels) return null;
  const mean = sum / n;
  return Math.max(0, sum2 / n - mean * mean);
}

/** Population variance of the 4-neighbour Laplacian over interior pixels; 0 below 3×3. */
function laplacianVariance(y: Float32Array, w: number, h: number): number {
  return laplacianVarianceIn(y, w, h, { x0: 0, y0: 0, x1: w, y1: h }, 1) ?? 0;
}

/** Start of tile `i` of `n` equal tiles over `size` px; the last tile takes the remainder. */
function tileStart(i: number, size: number, n: number): number {
  return i * Math.floor(size / n);
}

/**
 * Max tile Laplacian variance (prd 3.15.1): {@link SHARPNESS_TILE_GRID}² tiles of
 * `floor(size / grid)` px (last row/column take the remainder); per tile the variance over its
 * image-interior pixels, tiles with < 2 such pixels skipped; 0 when every tile is skipped.
 */
function laplacianTileMax(y: Float32Array, w: number, h: number): number {
  const g = SHARPNESS_TILE_GRID;
  let max = 0;
  for (let ty = 0; ty < g; ty++) {
    for (let tx = 0; tx < g; tx++) {
      const rect = {
        x0: tileStart(tx, w, g),
        y0: tileStart(ty, h, g),
        x1: tx === g - 1 ? w : tileStart(tx + 1, w, g),
        y1: ty === g - 1 ? h : tileStart(ty + 1, h, g),
      };
      const v = laplacianVarianceIn(y, w, h, rect, 2);
      if (v !== null && v > max) max = v;
    }
  }
  return max;
}

/**
 * Raw sharpness (prd 3.2.2, 3.3): variance of the 4-neighbour Laplacian of Rec.709 luma (0..255),
 * interior pixels only. Unbounded (≥ 0); core normalizes it by the trip P95 (`sharpnessNorm`).
 *
 * @throws AppError `E_INTERNAL` when `img` is malformed
 */
export function sharpness(img: RgbaImage): number {
  assertRgba(img);
  return laplacianVariance(lumaPlane(img), img.width, img.height);
}

/**
 * Sharpest-region sharpness (prd 3.15.1): luma as in {@link sharpness}, split into a 4 × 4 grid of
 * equal tiles (last row/column take the remainder), variance of the 4-neighbour Laplacian over
 * each tile's image-interior pixels, max over tiles. ≥ 0; 0 when no tile has ≥ 2 such pixels.
 *
 * @throws AppError `E_INTERNAL` when `img` is malformed
 */
export function sharpnessTileMax(img: RgbaImage): number {
  assertRgba(img);
  return laplacianTileMax(lumaPlane(img), img.width, img.height);
}

/** Exposure from a luma plane (0..255), prd 3.5. */
function exposureOf(y: Float32Array): number {
  let sum = 0;
  let clipped = 0;
  for (const l of y) {
    sum += l;
    if (l <= CLIP_LOW_LUMA || l >= CLIP_HIGH_LUMA) clipped++;
  }
  const meanLuma = sum / y.length / 255;
  const clippedFraction = clipped / y.length;
  const balance = 1 - Math.abs(meanLuma - EXPOSURE_TARGET_LUMA) / EXPOSURE_LUMA_RANGE;
  return clamp01(balance * (1 - clippedFraction));
}

/**
 * Exposure quality 0..1 (prd 3.5): `(1 − |meanLuma − 0.45| / 0.55) × (1 − clippedFraction)`,
 * meanLuma = mean Rec.709 luma / 255, clippedFraction = share of pixels with luma ≤
 * {@link CLIP_LOW_LUMA} or ≥ {@link CLIP_HIGH_LUMA}.
 *
 * @throws AppError `E_INTERNAL` when `img` is malformed
 */
export function exposure(img: RgbaImage): number {
  assertRgba(img);
  return exposureOf(lumaPlane(img));
}

/**
 * Colorfulness 0..1 (prd 3.5), Hasler–Süsstrunk on 0..255 values: rg = R − G,
 * yb = (R + G) / 2 − B, `M = √(σ_rg² + σ_yb²) + 0.3 · √(μ_rg² + μ_yb²)` (population σ),
 * result `min(1, M / 100)`.
 *
 * @throws AppError `E_INTERNAL` when `img` is malformed
 */
export function colorfulness(img: RgbaImage): number {
  assertRgba(img);
  return colorfulnessOf(img.data, img.width * img.height);
}

/** Colorfulness of `n` RGBA pixels in `d` (prd 3.5); the shape is already validated. */
function colorfulnessOf(d: Uint8ClampedArray, n: number): number {
  let sRg = 0;
  let sYb = 0;
  let sRg2 = 0;
  let sYb2 = 0;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i] ?? 0;
    const g = d[i + 1] ?? 0;
    const rg = r - g;
    const yb = 0.5 * (r + g) - (d[i + 2] ?? 0);
    sRg += rg;
    sYb += yb;
    sRg2 += rg * rg;
    sYb2 += yb * yb;
  }
  const mRg = sRg / n;
  const mYb = sYb / n;
  const sdRg = Math.sqrt(Math.max(0, sRg2 / n - mRg * mRg));
  const sdYb = Math.sqrt(Math.max(0, sYb2 / n - mYb * mYb));
  const m = Math.hypot(sdRg, sdYb) + COLORFULNESS_MEAN_WEIGHT * Math.hypot(mRg, mYb);
  return clamp01(m / COLORFULNESS_SCALE);
}

/**
 * Tone features (prd 3.20.1) of `n` RGBA pixels in `d`, one pass; the shape is already validated.
 * Luma is recomputed in float64 on 0..1 sRGB values instead of reusing {@link lumaPlane}: the
 * plane is float32 on the 0..255 scale, and its rounding could move a pixel across a histogram
 * bin edge or the inclusive 0.1 / 0.9 `midMean` bounds.
 */
function toneOf(d: Uint8ClampedArray, n: number): Tone {
  const counts = new Uint32Array(TONE_HIST_BINS);
  const all = new Float64Array(3);
  const mid = new Float64Array(3);
  let midCount = 0;
  for (let i = 0; i < d.length; i += 4) {
    const r = (d[i] ?? 0) / 255;
    const g = (d[i + 1] ?? 0) / 255;
    const b = (d[i + 2] ?? 0) / 255;
    const y = luma(r, g, b);
    const bin = Math.max(0, Math.min(TONE_HIST_BINS - 1, Math.floor(y * TONE_HIST_BINS)));
    counts[bin] = (counts[bin] ?? 0) + 1;
    addRgb(all, r, g, b);
    if (y >= TONE_MID_LUMA_MIN && y <= TONE_MID_LUMA_MAX) {
      addRgb(mid, r, g, b);
      midCount++;
    }
  }
  const [sums, count] = midCount > 0 ? [mid, midCount] : [all, n];
  const mean = (c: number): number => clamp01((sums[c] ?? 0) / count);
  return {
    lumaHist: Float32Array.from(counts, (c) => c / n),
    midMean: [mean(0), mean(1), mean(2)],
  };
}

function addRgb(acc: Float64Array, r: number, g: number, b: number): void {
  acc[0] = (acc[0] ?? 0) + r;
  acc[1] = (acc[1] ?? 0) + g;
  acc[2] = (acc[2] ?? 0) + b;
}

/**
 * Tone features (prd 3.20.1): `lumaHist` = normalized {@link TONE_HIST_BINS}-bin histogram of the
 * Rec.709 luma of 0..1 sRGB values (bin = `min(63, floor(luma · 64))`, sums to 1); `midMean` =
 * mean sRGB (0..1) of the pixels with luma in [{@link TONE_MID_LUMA_MIN}, {@link TONE_MID_LUMA_MAX}],
 * or of all pixels when none qualifies.
 *
 * @throws AppError `E_INTERNAL` when `img` is malformed
 */
export function tone(img: RgbaImage): Tone {
  assertRgba(img);
  return toneOf(img.data, img.width * img.height);
}

/** Tier-1 histogram for the tier-1 image plus dHash of its 9×8 rendition (prd 3.2.1). */
export function tier1Metrics(tier1: RgbaImage, dHashInput: RgbaImage): Tier1Metrics {
  return { dHash: dHash(dHashInput), hist: hist64(tier1) };
}

/**
 * All tier-2 metrics of a 512 px image (prd 3.2.2), luma computed once.
 *
 * @throws AppError `E_INTERNAL` when `img` is malformed
 */
export function tier2Metrics(img: RgbaImage): Tier2Metrics {
  assertRgba(img);
  const y = lumaPlane(img);
  return {
    sharpness: laplacianVariance(y, img.width, img.height),
    sharpnessTileMax: laplacianTileMax(y, img.width, img.height),
    exposure: exposureOf(y),
    colorfulness: colorfulnessOf(img.data, img.width * img.height),
    tone: toneOf(img.data, img.width * img.height),
  };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
