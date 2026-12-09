import type { SlideFormat } from '@trip-pack/core';

/**
 * Smallest exported slide width (Instagram minimum); smaller sources are upscaled to it. The slide
 * size is per slide, see `exportSizeFor` (prd 3.17.1, replaces the fixed 1080×1350 of prd 3.12.1).
 */
export const EXPORT_MIN_WIDTH_PX = 1080; // prd 3.17.1

/** Largest exported slide width; larger sources are downscaled to it (prd 3.17.1). */
export const EXPORT_MAX_WIDTH_PX = 2160; // prd 3.17.1

/**
 * Exported widths are multiples of this step (`round4(w_src)`, prd 3.17.1 / 3.22.3): prd 3.17.1
 * says "round to even"; an even W can give a fractional 4:5 H (1082 → 1352.5), a multiple of 4 is
 * also even. Used as is for `4:5`, `1:1` and `original`; see {@link EXPORT_WIDTH_STEPS_PX}.
 */
export const EXPORT_WIDTH_STEP_PX = 4; // prd 3.17.1

/**
 * Width step per fixed slide format (prd 3.22.3): the smallest multiple of
 * {@link EXPORT_WIDTH_STEP_PX} for which `H = W / aspect` is an integer —
 * `4:5` → 4 (H = 5W/4), `3:4` → 12 (H = 4W/3 needs W ≡ 0 mod 3), `1:1` → 4 (H = W).
 * 1080 and 2160 are multiples of every step, so the clamps stay on the grid.
 */
export const EXPORT_WIDTH_STEPS_PX: Readonly<Record<Exclude<SlideFormat, 'original'>, number>> = {
  '4:5': 4, // prd 3.22.3
  '3:4': 12, // prd 3.22.3
  '1:1': 4, // prd 3.22.3
};

/** Longest exported side of an `original` slide (very tall originals are scaled down to it). */
export const EXPORT_MAX_LONG_SIDE_PX = 4096; // prd 3.22.3

/** Width of a slide preview, any format; the height follows the slide aspect (prd 3.22.3). */
export const PREVIEW_WIDTH_PX = 360; // prd 3.22.3

/**
 * Longest side of an `original` slide preview (= 360 · 2.5): a very tall original keeps its
 * aspect and is scaled down to it; engineering value, not a PRD number.
 */
export const PREVIEW_MAX_LONG_SIDE_PX = 900;

/** JPEG quality of exported slides (prd 3.17.1; was 0.90 in prd 3.12.1). */
export const JPEG_QUALITY = 0.95; // prd 3.17.1

/** Gaussian σ of the `fit` background, in px at {@link BLUR_REFERENCE_WIDTH_PX} output width. */
export const BLUR_SIGMA_PX_AT_REFERENCE = 40; // prd 3.8.5

/** Output width at which {@link BLUR_SIGMA_PX_AT_REFERENCE} applies; σ scales linearly with width. */
export const BLUR_REFERENCE_WIDTH_PX = 1080; // prd 3.8.5

/** The `fit` background is darkened by 30 %: its colour is multiplied by `1 − 0.3`. */
export const FIT_BACKGROUND_DARKEN = 0.3; // prd 3.8.5

/**
 * Target σ (px) of the blur at reduced resolution. The background is rendered at
 * `outputWidth · min(1, BLUR_REDUCED_SIGMA_PX / σ)` so the separable kernel stays short
 * (≈ 61 taps at 1080 px output); engineering value, not a PRD number.
 */
export const BLUR_REDUCED_SIGMA_PX = 10;

/** Kernel half-width cap of the blur shader (`MAX_RADIUS` in blur.glsl); radius = ceil(3σ). */
export const BLUR_MAX_RADIUS_TAPS = 64;

/** Largest accepted output side; larger requests are a programming error (`E_INTERNAL`). */
export const MAX_OUTPUT_SIDE_PX = 4096;

/**
 * Local tone base (prd 3.20.6): the luma base is rendered at 1/16 of the resolution the source has
 * in the output (its whole frame at the output scale), blurred, and sampled bilinearly.
 */
export const LOCAL_TONE_BASE_DIVISOR = 16; // prd 3.20.6

/** σ of the base blur as a share of the base long side ("2 % of the long side", prd 3.20.6). */
export const LOCAL_TONE_BASE_SIGMA_SHARE = 0.02; // prd 3.20.6

/**
 * Smallest long side (px) of the luma base, so tiny previews still get a meaningful base;
 * engineering value, not a PRD number.
 */
export const LOCAL_TONE_BASE_MIN_LONG_SIDE_PX = 32;

/**
 * Largest long side (px) of the luma base: keeps σ (2 % → ≤ 20.5 px) within the blur kernel cap
 * ({@link BLUR_MAX_RADIUS_TAPS} = ceil(3σ)) for extreme crops of panoramas; engineering value.
 */
export const LOCAL_TONE_BASE_MAX_LONG_SIDE_PX = 1024;

/**
 * The luma base texture size is rounded up to a multiple of this, so consecutive export slides
 * (sizes vary per slide, prd 3.17.1) reuse one render target pair; engineering value.
 */
export const LOCAL_TONE_BASE_SIZE_STEP_PX = 32;
