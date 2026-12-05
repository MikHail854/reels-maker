import type { Look } from '../types/request';

/**
 * Ids of the 3D LUT files shipped in `packages/assets/luts/<id>.cube` (33³, prd 3.8.7).
 * `natural` has no LUT.
 */
export const LUT_IDS = ['warm', 'cinematic', 'film'] as const;

/** Id of a look LUT; the file is `packages/assets/luts/<id>.cube`. */
export type LutId = (typeof LUT_IDS)[number];

/** Edge length of every look LUT (`LUT_3D_SIZE`). */
export const LUT_SIZE = 33; // prd 3.8.7

/**
 * How a look is rendered after colour normalization (prd 3.8.6–7).
 * `lutId: null` means normalization only; otherwise the LUT result is mixed with the normalized
 * colour by `intensity` (normalized 0..1, 1 = full LUT).
 */
export type LookPreset = {
  readonly lutId: LutId | null;
  /** Normalized LUT mix, 0..1 (0 for `natural`). */
  readonly intensity: number;
};

/** Preset LUT mix of the `warm` look. Product tuning value, not a PRD number. */
export const WARM_LUT_INTENSITY = 0.8;
/** Preset LUT mix of the `cinematic` look. Product tuning value, not a PRD number. */
export const CINEMATIC_LUT_INTENSITY = 0.7;
/** Preset LUT mix of the `film` look. Product tuning value, not a PRD number. */
export const FILM_LUT_INTENSITY = 0.75;

/** Look → render preset (prd 2.1, prd 3.8.7). */
export const LOOK_PRESETS: Readonly<Record<Look, LookPreset>> = Object.freeze({
  natural: Object.freeze({ lutId: null, intensity: 0 }), // prd 3.8.7: normalization only
  warm: Object.freeze({ lutId: 'warm', intensity: WARM_LUT_INTENSITY }),
  cinematic: Object.freeze({ lutId: 'cinematic', intensity: CINEMATIC_LUT_INTENSITY }),
  film: Object.freeze({ lutId: 'film', intensity: FILM_LUT_INTENSITY }),
});

/**
 * Returns the render preset of a look: which 33³ LUT to apply after colour normalization and at
 * what intensity (normalized 0..1). `natural` → `{ lutId: null, intensity: 0 }` (normalization
 * only). The same look applies to the whole trip (prd 3.8.7).
 */
export function lookPreset(look: Look): LookPreset {
  return LOOK_PRESETS[look];
}
