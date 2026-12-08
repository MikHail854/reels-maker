/**
 * Auto-enhance (prd 3.20.3–3.20.5): per-photo estimate of the slide color from the tier-2 tone
 * features, one style per carousel (harmonization) and the user's on/off switches and strength.
 * Pure: the same tone features give the same colors.
 */
import {
  ENHANCE_BLACK_MAX,
  ENHANCE_BLACK_PERCENTILE,
  ENHANCE_CONTRAST_GAIN,
  ENHANCE_CONTRAST_MAX,
  ENHANCE_CONTRAST_TARGET_STD,
  ENHANCE_GAMMA_MAX,
  ENHANCE_GAMMA_MIN,
  ENHANCE_HIGHLIGHTS_GAIN,
  ENHANCE_HIGHLIGHTS_MAX,
  ENHANCE_HIGHLIGHTS_PERCENTILE,
  ENHANCE_HIGHLIGHTS_RANGE,
  ENHANCE_HIGHLIGHTS_THRESHOLD,
  ENHANCE_NIGHT_GAMMA_MIN,
  ENHANCE_NIGHT_P50,
  ENHANCE_NIGHT_SHADOWS_MAX,
  ENHANCE_SHADOWS_GAIN,
  ENHANCE_SHADOWS_MAX,
  ENHANCE_SHADOWS_PERCENTILE,
  ENHANCE_SHADOWS_THRESHOLD,
  ENHANCE_TARGET_MEDIAN,
  ENHANCE_VIBRANCE_GAIN,
  ENHANCE_VIBRANCE_MAX,
  ENHANCE_VIBRANCE_THRESHOLD,
  ENHANCE_WARM_RATIO,
  ENHANCE_WB_K,
  ENHANCE_WB_K_WARM,
  ENHANCE_WHITE_MIN,
  ENHANCE_WHITE_PERCENTILE,
  HARMONIZE_ALPHA,
  HARMONIZE_TEMPERATURE_LIMIT,
  WB_GAIN_MAX,
  WB_GAIN_MIN,
} from '../constants';
import type { Tone } from '../types/features';
import type { PhotoItem } from '../types/media';
import type { EnhanceOverride, Slide, SlideColor } from '../types/plan';
import { IDENTITY_COLOR } from './color';

/** Guards logs and divisions against zero channel means / degenerate medians. Not a PRD number. */
const EPSILON = 1e-6;
/** Median luma P50 (prd 3.20.3.3). */
const MEDIAN = 0.5;

type Rgb = readonly [number, number, number];

/** The tone curve of steps 2–3 (prd 3.20.3): levels, then gamma. */
export type ToneCurve = Pick<SlideColor, 'black' | 'white' | 'gamma'>;

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function histTotal(hist: Float32Array): number {
  let total = 0;
  for (const v of hist) if (v > 0) total += v;
  return total;
}

/**
 * Luma percentile `P_q` (prd 3.20.3) of a luma histogram over 0..1 with equal-width bins and
 * linear interpolation inside the bin that crosses `q`. The histogram need not sum exactly to 1.
 *
 * @param q quantile 0..1 (e.g. 0.005 for P0.5)
 * @returns luma 0..1, `null` when the histogram has no mass
 */
export function lumaPercentile(hist: Float32Array, q: number): number | null {
  const total = histTotal(hist);
  if (!(total > 0)) return null;
  const target = clamp(q, 0, 1) * total;
  let cumulative = 0;
  for (let bin = 0; bin < hist.length; bin++) {
    const mass = hist[bin] ?? 0;
    if (!(mass > 0)) continue;
    if (cumulative + mass >= target) {
      return (bin + clamp((target - cumulative) / mass, 0, 1)) / hist.length;
    }
    cumulative += mass;
  }
  return 1;
}

/**
 * `L(x)` (prd 3.20.3): luma `x` (0..1) mapped through the levels (`(x − black)/(white − black)`,
 * clamped to 0..1) and then the gamma (`x^gamma`). White balance is not part of `L`.
 */
export function mapLuma(x: number, curve: ToneCurve): number {
  const range = curve.white - curve.black;
  const level = range > 0 ? clamp((x - curve.black) / range, 0, 1) : clamp(x, 0, 1);
  return level ** curve.gamma;
}

/**
 * Luma standard deviation of a histogram after the tone curve (prd 3.20.3.6): bin centers mapped
 * through {@link mapLuma}, weighted by bin mass. 0 for an empty histogram.
 */
export function lumaStd(hist: Float32Array, curve: ToneCurve): number {
  const total = histTotal(hist);
  if (!(total > 0)) return 0;
  let mean = 0;
  let square = 0;
  for (let bin = 0; bin < hist.length; bin++) {
    const mass = hist[bin] ?? 0;
    if (!(mass > 0)) continue;
    const y = mapLuma((bin + 0.5) / hist.length, curve);
    mean += (mass * y) / total;
    square += (mass * y * y) / total;
  }
  return Math.sqrt(Math.max(0, square - mean * mean));
}

/**
 * Step 1 (prd 3.20.3.1): gray-world gains `gray / midMean_c` applied by share `k` (0.6; 0.25 when
 * `r / b > 1.4`, warm scenes), clamped to [0.85, 1.15]. A black `midMean` → unit gains.
 */
export function estimateWhiteBalance(midMean: Rgb): Rgb {
  const gray = (midMean[0] + midMean[1] + midMean[2]) / 3;
  if (!(gray > EPSILON)) return [1, 1, 1];
  const warm = midMean[0] / Math.max(midMean[2], EPSILON) > ENHANCE_WARM_RATIO;
  const k = warm ? ENHANCE_WB_K_WARM : ENHANCE_WB_K;
  const gain = (m: number): number =>
    clamp(1 + k * (gray / Math.max(m, EPSILON) - 1), WB_GAIN_MIN, WB_GAIN_MAX);
  return [gain(midMean[0]), gain(midMean[1]), gain(midMean[2])];
}

/** Levels-normalized median `M = (P50 − black) / (white − black)` (prd 3.20.3.3). */
function normalizedMedian(p50: number, black: number, white: number): number {
  return clamp((p50 - black) / (white - black), 0, 1);
}

/**
 * Gamma that maps the normalized median `M` to `target` (`M^gamma = target`, prd 3.20.3.3,
 * prd 3.20.4), clamped to [0.7, 1.4]; night shots (`P50 < 0.12`) keep `gamma ≥ 0.85`.
 * `M` at 0 → the brightest gamma, `M` at 1 → the darkest.
 */
export function solveGamma(m: number, target: number, night: boolean): number {
  let gamma: number;
  if (m <= EPSILON) gamma = ENHANCE_GAMMA_MIN;
  else if (m >= 1 - EPSILON) gamma = ENHANCE_GAMMA_MAX;
  else gamma = Math.log(clamp(target, EPSILON, 1 - EPSILON)) / Math.log(m);
  gamma = clamp(gamma, ENHANCE_GAMMA_MIN, ENHANCE_GAMMA_MAX);
  return night ? Math.max(gamma, ENHANCE_NIGHT_GAMMA_MIN) : gamma;
}

/** Steps 4–6 (prd 3.20.3.4–6) from the tone curve of steps 2–3. */
function localTone(hist: Float32Array, curve: ToneCurve, night: boolean) {
  const L = (q: number): number => mapLuma(lumaPercentile(hist, q) ?? 0, curve);
  const shadows = clamp(
    (ENHANCE_SHADOWS_GAIN * (ENHANCE_SHADOWS_THRESHOLD - L(ENHANCE_SHADOWS_PERCENTILE))) /
      ENHANCE_SHADOWS_THRESHOLD,
    0,
    night ? ENHANCE_NIGHT_SHADOWS_MAX : ENHANCE_SHADOWS_MAX,
  );
  const highlights = clamp(
    (ENHANCE_HIGHLIGHTS_GAIN * (L(ENHANCE_HIGHLIGHTS_PERCENTILE) - ENHANCE_HIGHLIGHTS_THRESHOLD)) /
      ENHANCE_HIGHLIGHTS_RANGE,
    0,
    ENHANCE_HIGHLIGHTS_MAX,
  );
  const std = lumaStd(hist, curve);
  const contrast = clamp(
    (ENHANCE_CONTRAST_GAIN * (ENHANCE_CONTRAST_TARGET_STD - std)) / ENHANCE_CONTRAST_TARGET_STD,
    0,
    ENHANCE_CONTRAST_MAX,
  );
  return { shadows, highlights, contrast, pivot: L(MEDIAN) };
}

/**
 * Step 7 (prd 3.20.3.7): `clamp(0.8 · (0.30 − colorfulness), 0, 0.3)`; unknown colorfulness → 0.
 */
function estimateVibrance(colorfulness: number | null): number {
  if (colorfulness === null) return 0;
  return clamp(
    ENHANCE_VIBRANCE_GAIN * (ENHANCE_VIBRANCE_THRESHOLD - colorfulness),
    0,
    ENHANCE_VIBRANCE_MAX,
  );
}

/**
 * Per-photo enhance estimate (prd 3.20.3) from the tier-2 tone features and colorfulness:
 * 1. white balance (`k` 0.6 / 0.25 for warm scenes, clamp [0.85, 1.15]);
 * 2. levels `black = min(P0.5, 0.08)`, `white = max(P99.5, 0.85)`;
 * 3. gamma toward median 0.46, clamp [0.7, 1.4]; night guard `P50 < 0.12` → `gamma ≥ 0.85`,
 *    `shadows ≤ 0.25`;
 * 4–6. shadows from `L(P10)`, highlights from `L(P97)`, contrast from the luma std after 2–3,
 *    `pivot = L(P50)`;
 * 7. vibrance from colorfulness.
 * No tone (`null`, not analyzed) or an empty histogram → {@link IDENTITY_COLOR}.
 *
 * @param colorfulness 0..1 (prd 3.2.2) or `null`
 */
export function estimateEnhance(tone: Tone | null, colorfulness: number | null): SlideColor {
  if (tone === null) return IDENTITY_COLOR;
  const hist = tone.lumaHist;
  const p50 = lumaPercentile(hist, MEDIAN);
  if (p50 === null) return IDENTITY_COLOR;
  const black = Math.min(lumaPercentile(hist, ENHANCE_BLACK_PERCENTILE) ?? 0, ENHANCE_BLACK_MAX);
  const white = Math.max(lumaPercentile(hist, ENHANCE_WHITE_PERCENTILE) ?? 1, ENHANCE_WHITE_MIN);
  const night = p50 < ENHANCE_NIGHT_P50;
  const gamma = solveGamma(normalizedMedian(p50, black, white), ENHANCE_TARGET_MEDIAN, night);
  return {
    wbGain: estimateWhiteBalance(tone.midMean),
    black,
    white,
    gamma,
    ...localTone(hist, { black, white, gamma }, night),
    vibrance: estimateVibrance(colorfulness),
  };
}

/** One slide for {@link harmonize}: its per-photo estimate and tone (`null` → left as is). */
export type HarmonizeSlide = { readonly color: SlideColor; readonly tone: Tone | null };

/** Predicted look of a slide after step 3 (prd 3.20.4). */
type SlideStats = {
  /** Levels-normalized median `M` (before gamma). */
  readonly m0: number;
  readonly night: boolean;
  /** Median luma `m_i = L(P50)`. */
  readonly median: number;
  /** Temperature `t_i = ln(r / b)` of the white-balanced `midMean`, clamped to ±ln 4. */
  readonly temperature: number;
  /** Luma std after steps 2–3. */
  readonly std: number;
};

function slideStats(tone: Tone, color: SlideColor): SlideStats | null {
  const p50 = lumaPercentile(tone.lumaHist, MEDIAN);
  if (p50 === null) return null;
  const m0 = normalizedMedian(p50, color.black, color.white);
  const r = tone.midMean[0] * color.wbGain[0];
  const b = tone.midMean[2] * color.wbGain[2];
  return {
    m0,
    night: p50 < ENHANCE_NIGHT_P50,
    median: m0 ** color.gamma,
    temperature: clamp(
      Math.log((r + EPSILON) / (b + EPSILON)),
      -HARMONIZE_TEMPERATURE_LIMIT,
      HARMONIZE_TEMPERATURE_LIMIT,
    ),
    std: lumaStd(tone.lumaHist, color),
  };
}

/** Median of a non-empty list (mean of the two middle values for an even count). */
function median(values: ReadonlyArray<number>): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const hi = sorted[mid] ?? 0;
  return sorted.length % 2 === 1 ? hi : ((sorted[mid - 1] ?? hi) + hi) / 2;
}

type Targets = { readonly median: number; readonly temperature: number; readonly std: number };

/** Moves one slide halfway (`α = 0.5`) toward the carousel targets (prd 3.20.4). */
function moveToward(color: SlideColor, s: SlideStats, t: Targets): SlideColor {
  const gamma = solveGamma(s.m0, s.median + HARMONIZE_ALPHA * (t.median - s.median), s.night);
  const shift = Math.exp((HARMONIZE_ALPHA * (t.temperature - s.temperature)) / 2);
  const [r, g, b] = color.wbGain;
  // prd 3.20.4: a flatter-than-target slide (std_i < std*) gets more contrast.
  const contrast = clamp(
    color.contrast +
      (HARMONIZE_ALPHA * ENHANCE_CONTRAST_GAIN * (t.std - s.std)) / ENHANCE_CONTRAST_TARGET_STD,
    0,
    ENHANCE_CONTRAST_MAX,
  );
  return {
    ...color,
    wbGain: [
      clamp(r * shift, WB_GAIN_MIN, WB_GAIN_MAX),
      g,
      clamp(b / shift, WB_GAIN_MIN, WB_GAIN_MAX),
    ],
    gamma,
    contrast,
    pivot: s.m0 ** gamma, // L(P50) under the harmonized gamma
  };
}

/**
 * One style per carousel (prd 3.20.4). For each slide with tone, predicts after step 3 the median
 * luma `m_i`, the temperature `t_i = ln(r/b)` of the white-balanced `midMean` and the luma std;
 * the targets are their medians over those slides. Each slide moves halfway (`α = 0.5`): gamma
 * re-solved for `m_i + α(m* − m_i)` (same clamps and night guard), `wbGain_r · e^{α(t*−t_i)/2}`,
 * `wbGain_b · e^{−α(t*−t_i)/2}` (clamp [0.85, 1.15]), contrast moved by
 * `α · 0.5 · (std* − std_i) / 0.22` (clamp [0, 0.35]); `pivot` follows the new gamma.
 * Slides without tone keep their color and do not count; with fewer than 2 slides with tone the
 * colors are returned unchanged.
 *
 * @returns colors in slide order
 */
export function harmonize(slides: ReadonlyArray<HarmonizeSlide>): SlideColor[] {
  const stats = slides.map((s) => (s.tone === null ? null : slideStats(s.tone, s.color)));
  const known = stats.filter((s): s is SlideStats => s !== null);
  if (known.length < 2) return slides.map((s) => s.color);
  const targets: Targets = {
    median: median(known.map((s) => s.median)),
    temperature: median(known.map((s) => s.temperature)),
    std: median(known.map((s) => s.std)),
  };
  return slides.map((slide, i) => {
    const s = stats[i];
    return s === null || s === undefined ? slide.color : moveToward(slide.color, s, targets);
  });
}

/**
 * Strength (prd 3.20.5): every parameter interpolated toward identity by `s` (0..1) — gains and
 * gamma `1 + s(v − 1)`, `white 1 − s(1 − v)`, `pivot` unchanged, the others `s · v`. Results are
 * clamped to the schema ranges against float rounding.
 */
export function withStrength(color: SlideColor, strength: number): SlideColor {
  const s = clamp(strength, 0, 1);
  const gain = (v: number): number => clamp(1 + s * (v - 1), WB_GAIN_MIN, WB_GAIN_MAX);
  const scale = (v: number, max: number): number => clamp(s * v, 0, max);
  return {
    wbGain: [gain(color.wbGain[0]), gain(color.wbGain[1]), gain(color.wbGain[2])],
    black: scale(color.black, ENHANCE_BLACK_MAX),
    white: clamp(1 - s * (1 - color.white), ENHANCE_WHITE_MIN, 1),
    gamma: clamp(1 + s * (color.gamma - 1), ENHANCE_GAMMA_MIN, ENHANCE_GAMMA_MAX),
    shadows: scale(color.shadows, ENHANCE_SHADOWS_MAX),
    highlights: scale(color.highlights, ENHANCE_HIGHLIGHTS_MAX),
    contrast: scale(color.contrast, ENHANCE_CONTRAST_MAX),
    pivot: color.pivot,
    vibrance: scale(color.vibrance, ENHANCE_VIBRANCE_MAX),
  };
}

/**
 * Effective switch of a slide of carousel `key` (prd 3.20.5):
 * `items[itemId] ?? carousels[key] ?? enabled ?? true`.
 */
export function isEnhanceEnabled(
  enhance: EnhanceOverride | undefined,
  key: string,
  itemId: string,
): boolean {
  return enhance?.items?.[itemId] ?? enhance?.carousels?.[key] ?? enhance?.enabled ?? true;
}

/** Tone of a photo (`null`: no features / not analyzed, prd 3.20.1). */
function toneOf(photo: PhotoItem | undefined): Tone | null {
  return photo?.features?.tone ?? null;
}

/** Per-photo estimate of a photo (prd 3.20.3); identity without tone. */
export function photoEnhance(photo: PhotoItem | undefined): SlideColor {
  return estimateEnhance(toneOf(photo), photo?.features?.colorfulness ?? null);
}

/**
 * Final colors of one carousel (prd 3.20.3–3.20.5): per-photo estimate of every slide's photo →
 * harmonization over the slides → per slide on/off ({@link isEnhanceEnabled}; off → identity) and
 * strength (default 1). Recomputed from `photos` (the slides' current colors are ignored), so the
 * result depends only on the slide set, the features and `enhance`.
 *
 * @param key carousel key (chapter id or `"summary"`)
 * @param photos photo lookup; a slide whose photo is missing gets the identity
 */
export function enhanceSlides(
  slides: ReadonlyArray<Slide>,
  key: string,
  photos: ReadonlyMap<string, PhotoItem>,
  enhance: EnhanceOverride | undefined,
): Slide[] {
  const inputs = slides.map((s) => {
    const photo = photos.get(s.itemId);
    return { color: photoEnhance(photo), tone: toneOf(photo) };
  });
  const harmonized = harmonize(inputs);
  const strength = enhance?.strength ?? 1;
  return slides.map((slide, i) => {
    const color = harmonized[i] ?? IDENTITY_COLOR;
    const on = isEnhanceEnabled(enhance, key, slide.itemId);
    return { ...slide, color: on ? withStrength(color, strength) : IDENTITY_COLOR };
  });
}
