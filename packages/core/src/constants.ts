/**
 * Numeric limits from the PRD that are shared by several core modules.
 * Step-specific thresholds live next to their step (one constants block per PRD step).
 */

/** Minimum photos per carousel (`TripSettings.carouselSize`). */
export const CAROUSEL_SIZE_MIN = 3; // prd 2.1
/** Maximum photos per carousel (`TripSettings.carouselSize`). */
export const CAROUSEL_SIZE_MAX = 20; // prd 2.1
/** Default photos per carousel. */
export const CAROUSEL_SIZE_DEFAULT = 10; // prd 2.1

/** Maximum media files per trip; extras are dropped with `E_TOO_MANY_FILES`. */
export const MAX_MEDIA_FILES = 3000; // prd 2.1, prd 3.1.3

/** Largest valid seed (`seed` is a uint32). */
export const SEED_MAX = 0xffff_ffff; // prd 2.1

/** Per-channel gray-world white-balance gain clamp. */
export const WB_GAIN_MIN = 0.92; // prd 3.8.6
/** Per-channel gray-world white-balance gain clamp. */
export const WB_GAIN_MAX = 1.08; // prd 3.8.6
/** Exposure gain clamp (toward mean luma 0.45). */
export const EXPOSURE_GAIN_MIN = 0.8; // prd 3.8.6
/** Exposure gain clamp (toward mean luma 0.45). */
export const EXPOSURE_GAIN_MAX = 1.25; // prd 3.8.6

/** Maximum alternates of the trip summary carousel. */
export const SUMMARY_ALTERNATES_MAX = 30; // prd 3.7b.9

/** Length of the colour histogram in `ItemFeatures.hist`. */
export const HIST_BINS = 64; // prd 2.2

/**
 * Tolerance for normalized-coordinate bounds checks (`x + w ≤ 1`), absorbing float rounding
 * from crop computations. Not a PRD number.
 */
export const RECT_EPSILON = 1e-9;
