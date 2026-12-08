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

/** Largest accepted photo; bigger files are excluded `unsupported` with `E_FILE_TOO_LARGE`. */
export const MAX_PHOTO_BYTES = 50 * 1024 * 1024; // prd 3.1.3 (50 MiB, binary units)
/** Largest accepted video; bigger files are excluded `unsupported` with `E_FILE_TOO_LARGE`. */
export const MAX_VIDEO_BYTES = 8 * 1024 * 1024 * 1024; // prd 3.1.3 (8 GiB, binary units)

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

/** A gap of at least this much between consecutive items always starts a new chapter. */
export const CHAPTER_MAX_GAP_MS = 4 * 3_600_000; // prd 3.6.2
/** Across a local day change, a gap of at least this much starts a new chapter. */
export const CHAPTER_DAY_CHANGE_GAP_MS = 3_600_000; // prd 3.6.2
/** Two geotagged consecutive items at least this far apart start a new chapter. */
export const CHAPTER_MAX_JUMP_KM = 30; // prd 3.6.2
/** Chapters with fewer kept photos merge into a same-day neighbour. */
export const CHAPTER_MERGE_MIN_PHOTOS = 6; // prd 3.6.3
/** Chapters with fewer kept photos get no carousel (`carousel = null`). */
export const CHAPTER_CAROUSEL_MIN_PHOTOS = 3; // prd 3.6.5

/** Chapters with more kept photos than this are split into episodes. */
export const EPISODE_SPLIT_MIN_PHOTOS = 40; // prd 3.18.1
/** Inside a dense chapter, a gap of at least this much starts a new episode. */
export const EPISODE_MAX_GAP_MS = 30 * 60_000; // prd 3.18.1
/** A move of at least this far from the last geotagged item may start a new episode. */
export const EPISODE_MAX_JUMP_KM = 1.5; // prd 3.18.1
/** The distance rule needs at least this gap between consecutive items (no split while driving). */
export const EPISODE_JUMP_MIN_GAP_MS = 10 * 60_000; // prd 3.18.1
/** Episodes with fewer kept photos merge into the time-closer neighbour episode. */
export const EPISODE_MIN_PHOTOS = 12; // prd 3.18.1
/** Episodes with more kept photos than this are cut again at their largest eligible gap. */
export const EPISODE_ADAPTIVE_MAX_PHOTOS = 60; // prd 3.18.1.2a
/** The adaptive cut only uses gaps of at least this much. */
export const EPISODE_ADAPTIVE_MIN_GAP_MS = 10 * 60_000; // prd 3.18.1.2a

/** A city farther than this from the point is not used as the place name. */
export const GEO_MAX_CITY_DISTANCE_KM = 50; // prd 3.10
/**
 * Country-only fallback radius (prd 3.10 "else country only"): GeoNames has no country polygons,
 * so the country of the nearest city within this radius stands in for the country of the point
 * (countryside, small islands, a few km offshore). Farther than that — open sea, ice caps,
 * deserts without towns — the place is `null`. Near borders the guess can name a neighbouring
 * country; acceptable for a chapter-title hint.
 */
export const GEO_COUNTRY_FALLBACK_KM = 300; // prd 3.10

/** Maximum alternates of the trip summary carousel. */
export const SUMMARY_ALTERNATES_MAX = 30; // prd 3.7b.9

/** Maximum `Carousel.coverOptions`: the first slides of the automatic order. */
export const COVER_OPTIONS_MAX = 5; // prd 3.16.7

/** Length of the colour histogram in `ItemFeatures.hist`. */
export const HIST_BINS = 64; // prd 2.2

/**
 * Rec.709 luma weights `[r, g, b]` applied to sRGB-encoded values (no linearization). Shared by
 * the analysis metrics (dHash, sharpness, prd 3.5 exposure, prd 3.20.1 tone) and the slide color
 * math, so both use one definition.
 */
export const LUMA_WEIGHTS = [0.2126, 0.7152, 0.0722] as const; // Rec.709; prd 3.5, 3.20.1

/** Length of the luma histogram in `ItemFeatures.tone.lumaHist`. */
export const TONE_HIST_BINS = 64; // prd 3.20.1

/**
 * Tolerance for normalized-coordinate bounds checks (`x + w ≤ 1`), absorbing float rounding
 * from crop computations. Not a PRD number.
 */
export const RECT_EPSILON = 1e-9;
