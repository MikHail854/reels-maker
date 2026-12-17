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

/**
 * Largest accepted photo in pixels (width × height); bigger ones are excluded `unsupported` with
 * `E_FILE_TOO_LARGE`. Covers 200 MP phone cameras and long panoramas; bounds one decode to ≈ 1 GB.
 */
export const MAX_PHOTO_PIXELS = 250_000_000; // prd 3.26.1

/** Largest valid seed (`seed` is a uint32). */
export const SEED_MAX = 0xffff_ffff; // prd 2.1

// --- Auto-enhance (prd 3.20.3–3.20.5; replaces the prd 3.8.6 normalization) ---------------------

/** Per-channel white-balance gain clamp (also after harmonization, prd 3.20.4). */
export const WB_GAIN_MIN = 0.85; // prd 3.20.3.1
/** Per-channel white-balance gain clamp (also after harmonization, prd 3.20.4). */
export const WB_GAIN_MAX = 1.15; // prd 3.20.3.1
/** Share `k` of the full gray-world gain that is applied. */
export const ENHANCE_WB_K = 0.6; // prd 3.20.3.1
/** Share `k` for warm scenes (sunset, golden hour, warm interiors keep their mood). */
export const ENHANCE_WB_K_WARM = 0.25; // prd 3.20.3.1
/** A scene is warm when `midMean_r / midMean_b` exceeds this ratio. */
export const ENHANCE_WARM_RATIO = 1.4; // prd 3.20.3.1

/** Luma percentile (0..1) that estimates the black point. */
export const ENHANCE_BLACK_PERCENTILE = 0.005; // prd 3.20.3.2 (P0.5)
/** The black point is never above this luma (fog/night are not stretched). */
export const ENHANCE_BLACK_MAX = 0.08; // prd 3.20.3.2
/** Luma percentile (0..1) that estimates the white point. */
export const ENHANCE_WHITE_PERCENTILE = 0.995; // prd 3.20.3.2 (P99.5)
/** The white point is never below this luma (snow/fog are not stretched). */
export const ENHANCE_WHITE_MIN = 0.85; // prd 3.20.3.2

/** Median luma the gamma step aims for. */
export const ENHANCE_TARGET_MEDIAN = 0.46; // prd 3.20.3.3
/** Gamma clamp (`x^gamma`; < 1 brightens). */
export const ENHANCE_GAMMA_MIN = 0.7; // prd 3.20.3.3
/** Gamma clamp (`x^gamma`; > 1 darkens). */
export const ENHANCE_GAMMA_MAX = 1.4; // prd 3.20.3.3
/** Night guard: a photo with `P50` below this luma is a night shot. */
export const ENHANCE_NIGHT_P50 = 0.12; // prd 3.20.3.3
/** Night guard: minimum gamma of a night shot. */
export const ENHANCE_NIGHT_GAMMA_MIN = 0.85; // prd 3.20.3.3
/** Night guard: maximum shadows lift of a night shot. */
export const ENHANCE_NIGHT_SHADOWS_MAX = 0.25; // prd 3.20.3.3

/** Shadows: luma percentile measured after levels + gamma. */
export const ENHANCE_SHADOWS_PERCENTILE = 0.1; // prd 3.20.3.4 (P10)
/** Shadows: `shadows = clamp(gain · (threshold − L(P10)) / threshold, 0, max)`. */
export const ENHANCE_SHADOWS_GAIN = 0.6; // prd 3.20.3.4
/** Shadows: lift starts when `L(P10)` is below this luma. */
export const ENHANCE_SHADOWS_THRESHOLD = 0.15; // prd 3.20.3.4
/** Shadows clamp. */
export const ENHANCE_SHADOWS_MAX = 0.5; // prd 3.20.3.4

/** Highlights: luma percentile measured after levels + gamma. */
export const ENHANCE_HIGHLIGHTS_PERCENTILE = 0.97; // prd 3.20.3.5 (P97)
/** Highlights: `highlights = clamp(gain · (L(P97) − threshold) / range, 0, max)`. */
export const ENHANCE_HIGHLIGHTS_GAIN = 0.5; // prd 3.20.3.5
/** Highlights: recovery starts when `L(P97)` is above this luma. */
export const ENHANCE_HIGHLIGHTS_THRESHOLD = 0.9; // prd 3.20.3.5
/** Highlights: luma range over which the recovery ramps up. */
export const ENHANCE_HIGHLIGHTS_RANGE = 0.1; // prd 3.20.3.5
/** Highlights clamp. */
export const ENHANCE_HIGHLIGHTS_MAX = 0.5; // prd 3.20.3.5

/** Contrast: `contrast = clamp(gain · (targetStd − std) / targetStd, 0, max)`. */
export const ENHANCE_CONTRAST_GAIN = 0.5; // prd 3.20.3.6
/** Contrast: luma standard deviation that needs no extra contrast. */
export const ENHANCE_CONTRAST_TARGET_STD = 0.22; // prd 3.20.3.6
/** Contrast clamp. */
export const ENHANCE_CONTRAST_MAX = 0.35; // prd 3.20.3.6

/** Vibrance: `vibrance = clamp(gain · (threshold − colorfulness), 0, max)`. */
export const ENHANCE_VIBRANCE_GAIN = 0.8; // prd 3.20.3.7
/** Vibrance: photos at least this colorful get none. */
export const ENHANCE_VIBRANCE_THRESHOLD = 0.3; // prd 3.20.3.7
/** Vibrance clamp. */
export const ENHANCE_VIBRANCE_MAX = 0.3; // prd 3.20.3.7

/** Harmonization: each slide moves this share of the way to the carousel targets. */
export const HARMONIZE_ALPHA = 0.5; // prd 3.20.4

/**
 * Harmonization: the temperature `t_i = ln(r/b)` is clamped to ±ln 4 so a saturated red/orange
 * subject (`midMean_b` ≈ 0) does not dominate the targets or push its own WB to both clamps.
 * Implementation guard, not a prd number.
 */
export const HARMONIZE_TEMPERATURE_LIMIT = Math.log(4);

/** Strength step of `PlanOverrides.enhance.strength` (0..1). */
export const ENHANCE_STRENGTH_STEP = 0.1; // prd 3.20.5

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

/** Minimum / maximum length of a generated caption, in Unicode code points. */
export const CAPTION_MIN_CHARS = 40; // prd 3.22.8.2
export const CAPTION_MAX_CHARS = 140; // prd 3.22.8.2
/** Allowed emoji count of a caption (a ZWJ sequence / flag counts as one). */
export const CAPTION_EMOJI_MIN = 1; // prd 3.22.8.2
export const CAPTION_EMOJI_MAX = 2; // prd 3.22.8.2
/** At most this many «!» in a caption. */
export const CAPTION_EXCLAMATIONS_MAX = 1; // prd 3.22.8.2
/** People condition: slides with ≥ 1 face needed before a caption may say «мы». */
export const CAPTION_PEOPLE_MIN_SLIDES = 2; // prd 3.22.8.2
/** Maximum length of a user-edited caption (`CarouselOverride.caption.text`), in code points. */
export const CAPTION_TEXT_MAX = 2200; // prd 3.22.8.1

/** Carousel scene: minimum mean softmax probability of the winning label. */
export const SCENE_MIN_MEAN = 0.35; // prd 3.22.8.4
/** Carousel scene: minimum share of slides on which the winning label is the per-slide argmax. */
export const SCENE_MIN_ARGMAX_SHARE = 0.4; // prd 3.22.8.4
/** `food` needs stronger evidence: minimum argmax share of the `food` label (owner gate T59). */
export const SCENE_FOOD_MIN_ARGMAX_SHARE = 0.6; // prd 3.22.8.7.3
/** `night` scene needs the cover's local hour in [19, 23] ∪ [0, 5] (whole hours, inclusive). */
export const SCENE_NIGHT_FROM_HOUR = 19; // prd 3.22.8.4
export const SCENE_NIGHT_TO_HOUR = 5; // prd 3.22.8.4
