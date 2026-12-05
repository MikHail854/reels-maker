/** Output size of exported carousel slides, 4:5 (prd 3.12.1, prd 3.8.1). */
export const EXPORT_SIZE = Object.freeze({ widthPx: 1080, heightPx: 1350 }); // prd 3.12.1

/** JPEG quality of exported slides (prd 3.12.1). */
export const JPEG_QUALITY = 0.9; // prd 3.12.1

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
