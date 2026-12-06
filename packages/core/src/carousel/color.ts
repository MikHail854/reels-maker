/**
 * Per-slide color normalization (prd 3.8.6): gray-world white balance and exposure gain toward a
 * mean luma of 0.45, estimated from the item's 4×4×4 RGB histogram (`ItemFeatures.hist`).
 */
import {
  EXPOSURE_GAIN_MAX,
  EXPOSURE_GAIN_MIN,
  HIST_BINS,
  WB_GAIN_MAX,
  WB_GAIN_MIN,
} from '../constants';
import type { SlideColor } from '../types/plan';

/** Mean luma the exposure gain aims for (0..1). */
export const TARGET_MEAN_LUMA = 0.45; // prd 3.8.6
/** Rec.709 luma weights on sRGB values (same as the analysis metrics, prd 3.5 exposure). */
export const LUMA_WEIGHTS = [0.2126, 0.7152, 0.0722] as const;
/** Levels per channel of the `hist` layout: bin = r·16 + g·4 + b, each channel 0..3. */
const HIST_LEVELS = 4;

/** No correction: unit gains. */
export const NEUTRAL_COLOR: SlideColor = Object.freeze({
  wbGain: Object.freeze([1, 1, 1] as const),
  exposureGain: 1,
});

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

/**
 * Mean sRGB channel values (0..1) from a normalized 4×4×4 RGB histogram, using bin centers
 * (`(level + 0.5) / 4`). `null` when the histogram has the wrong size or no mass.
 */
export function histChannelMeans(hist: Float32Array): readonly [number, number, number] | null {
  if (hist.length !== HIST_BINS) return null;
  let total = 0;
  const sums = [0, 0, 0];
  for (let bin = 0; bin < HIST_BINS; bin++) {
    const weight = hist[bin] ?? 0;
    if (!(weight > 0)) continue;
    const levels = [bin >> 4, (bin >> 2) & 3, bin & 3];
    levels.forEach((level, c) => {
      sums[c] = (sums[c] ?? 0) + (weight * (level + 0.5)) / HIST_LEVELS;
    });
    total += weight;
  }
  if (total <= 0) return null;
  return [(sums[0] ?? 0) / total, (sums[1] ?? 0) / total, (sums[2] ?? 0) / total];
}

/**
 * Color normalization of a slide (prd 3.8.6): gray-world gains `mean / channelMean` clamped to
 * [0.92, 1.08]; exposure gain `0.45 / meanLuma` clamped to [0.8, 1.25] (luma of the white-balanced
 * means). Estimated from the tier-1 histogram — the coarse 4-level bins bound the precision, which
 * the narrow clamps make acceptable. No histogram / empty histogram → {@link NEUTRAL_COLOR}.
 *
 * @param hist normalized 4×4×4 RGB histogram (`ItemFeatures.hist`) or `null`
 */
export function slideColor(hist: Float32Array | null): SlideColor {
  const means = hist === null ? null : histChannelMeans(hist);
  if (means === null) return NEUTRAL_COLOR;
  const gray = (means[0] + means[1] + means[2]) / 3;
  const wbGain = means.map((m) =>
    m > 0 ? clamp(gray / m, WB_GAIN_MIN, WB_GAIN_MAX) : WB_GAIN_MAX,
  );
  const luma = means.reduce((sum, m, c) => sum + m * (wbGain[c] ?? 1) * (LUMA_WEIGHTS[c] ?? 0), 0);
  const exposureGain =
    luma > 0
      ? clamp(TARGET_MEAN_LUMA / luma, EXPOSURE_GAIN_MIN, EXPOSURE_GAIN_MAX)
      : EXPOSURE_GAIN_MAX;
  return {
    wbGain: [wbGain[0] ?? 1, wbGain[1] ?? 1, wbGain[2] ?? 1],
    exposureGain,
  };
}
