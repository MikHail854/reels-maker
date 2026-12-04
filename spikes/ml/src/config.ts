/** PRD constants used by the spike (defaults; the calibration UI varies them). */

/** Bump when feature extraction changes so the IndexedDB cache is invalidated (prd 3.9). */
// v2: HEIC via libheif + HEIF thumbnail tier 1, exifr HEIC fix
// v3: embedding cache keyed by EP; int8 blocked on WebGPU (degenerate vectors), validity self-check
export const ANALYSIS_VERSION = 3;

/** prd 3.1.2 — photo extensions; HEIC decodes natively where supported (Safari), else via libheif. */
export const PHOTO_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif'] as const;
/** prd 3.1.3 */
export const MAX_FILES = 3000;
export const DEFAULT_SPIKE_ITEMS = 1000;

/** prd 3.2.1 — tier-1 image long side and minimum embedded-thumbnail size. */
export const TIER1_LONG_SIDE_PX = 256;
export const TIER1_MIN_THUMB_PX = 160;
/** Experiment (not PRD): tier-1 with short side 224 so the 224 center crop never upsamples. */
export const TIER1_SHORT_SIDE_EXPERIMENT_PX = 224;
/** prd 3.2.2 — tier-2 long side. */
export const TIER2_LONG_SIDE_PX = 512;

/** prd 3.3 — junk thresholds. */
export const JUNK = {
  zeroShot: 0.6,
  accidentalExposure: 0.1,
  accidentalColorfulness: 0.05,
  darkExposure: 0.15,
  blurrySharpnessNorm: 0.12,
  faceAreaMin: 0.05,
  logitScale: 100,
} as const;
/** Calibration sweeps (task T3). */
export const ZS_THRESHOLDS = [0.5, 0.6, 0.7] as const;
export const DARK_SWEEP = [0.1, 0.15, 0.2] as const;
export const BLURRY_SWEEP = [0.08, 0.12, 0.16] as const;

/** prd 3.4 — near-duplicate defaults and calibration ranges. */
export const DUPS = { windowSec: 120, cosine: 0.93, hamming: 8 } as const;
export const DUP_WINDOWS_SEC = [30, 60, 120, 300] as const;
export const DUP_COSINES = [
  0.85, 0.86, 0.87, 0.88, 0.89, 0.9, 0.91, 0.92, 0.93, 0.94, 0.95, 0.96, 0.97, 0.98,
];
export const DUP_HAMMINGS = [4, 6, 8, 10, 12, 14];

/** prd 3.13 — worker pool size. */
export function poolSize(): number {
  return Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
}

/** Labels of the zero-shot prompt set (prd 3.3), in prompts JSON order. */
export const ZS_LABELS = ['travel', 'screenshot', 'document', 'accidental'] as const;
export type ZsLabel = (typeof ZS_LABELS)[number];
