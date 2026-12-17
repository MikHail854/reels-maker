/** Image decode / video poster constants (one place, reels-conventions §2). */

/**
 * Tier-1 image: long side ≤ 256 px (prd 3.2.1). Pending T3 calibration ("short side 224",
 * planning §3): change it here only; every API also takes it as a parameter.
 */
export const TIER1_MAX_LONG_SIDE_PX = 256;

/** An embedded EXIF/HEIF thumbnail is used for tier 1 when its long side is ≥ 160 px (prd 3.2.1). */
export const THUMB_MIN_LONG_SIDE_PX = 160;

/** Tier-2 image: 512 px long side (prd 3.2.2). */
export const TIER2_LONG_SIDE_PX = 512;

/** Video poster position: 10% of the duration (prd 3.2.3). */
export const POSTER_POSITION = 0.1;

/**
 * Max relative difference between the aspect ratios of an EXIF thumbnail (after orientation) and
 * the main image; a larger one means a letterboxed/cropped thumbnail → not used (T2 review).
 */
export const THUMB_ASPECT_TOLERANCE = 0.02;

/**
 * Concurrent HEVC decoders (HEIC tiles + video posters) per thread: hardware decoders fail under
 * contention (T2 real run, planning §3).
 */
export const MAX_HEVC_DECODERS = 2;

/** One WebCodecs decode (all tiles of a HEIC / one poster) must finish within this (T2: p95 ≈ 0.5 s). */
export const HEVC_DECODE_TIMEOUT_MS = 20_000;

/** libheif workers at most (T2: 4 workers → 2.0–2.6 GB peak, planning §3). */
export const MAX_LIBHEIF_WORKERS = 2;

/** A libheif worker is recycled after this many decodes, dropping its grown wasm heap (planning §3). */
export const LIBHEIF_RECYCLE_AFTER = 20;

/** One libheif decode must finish within this (T2: full decode p95 ≈ 2.6 s). */
export const LIBHEIF_TIMEOUT_MS = 60_000;

/** One `createImageBitmap` decode must finish within this (prd 3.26.3: hostile progressive JPEGs). */
export const RASTER_DECODE_TIMEOUT_MS = 60_000;

/**
 * Photos above this many pixels are decoded one at a time (prd 3.26.1): several 200 MP frames at
 * once would exhaust the tab's memory. 48 MP phone photos stay parallel.
 */
export const LARGE_PHOTO_PIXELS = 64_000_000;

/** Largest embedded EXIF thumbnail we decode; a bigger one is ignored (prd 3.26.1). */
export const MAX_EXIF_THUMB_PIXELS = 4_000_000;

/** Most bytes of a photo given to the EXIF parser (real EXIF: tens of KB; prd 3.26.2). */
export const MAX_EXIF_BYTES = 1024 * 1024;

/** Reading one video's metadata must finish within this (prd 3.26.3). */
export const VIDEO_META_TIMEOUT_MS = 60_000;

/** Never enqueue to a decoder while its queue holds more than this (reels-conventions §4). */
export const MAX_DECODE_QUEUE = 4;
