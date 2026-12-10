/** Prefix of the default trip name `Trip_<dateFrom>_<dateTo>` (prd 2.4). */
export const TRIP_NAME_PREFIX = 'Trip'; // prd 2.4

/** Minimal width of the slide number `NN.jpg` (prd 2.4, prd 3.22.7.3). */
export const NUMBER_PREFIX_MIN_DIGITS = 2; // prd 2.4

/**
 * Length caps (Unicode code points) of generated names. Engineering values, not PRD numbers.
 * Worst-case path relative to the picked folder (prd 3.22.7.3, no `carousels/`/`originals/` level):
 * `<trip ≤ 60 + " (nnnn)" 7>/<NNN 3 + " " 1 + title ≤ 40>/<NNN.jpg 7>` =
 * 67 + 1 + 44 + 1 + 7 = 120 code points (NNN: 100+ carousels; a single-carousel save drops the
 * trip level and adds ` (nnnn)` to the carousel folder instead). Code points outside the BMP count
 * twice in UTF-16, but such titles are short in practice; the rest of the Windows 260-char
 * `MAX_PATH` is left for the picked folder itself, so these caps are a mitigation, not a guarantee.
 */
export const MAX_TRIP_NAME_LENGTH = 60;
/** Cap of the title part of a carousel folder name (see {@link MAX_TRIP_NAME_LENGTH}). */
export const MAX_TITLE_LENGTH = 40;

/**
 * Slides decoded/rendered at the same time during export. Bounds memory (one downscaled source
 * bitmap per in-flight slide, planning §3: no HEIC memory peak) and keeps the renderer worker
 * busy while the next source decodes (the worker client has no backpressure). Engineering value.
 */
export const EXPORT_RENDER_CONCURRENCY = 2;

/** Upper bound of ` (n)` suffix attempts when a folder name is taken (prd 3.12.6). */
export const MAX_NAME_SUFFIX = 10_000;

/**
 * Most file data (bytes) of one ZIP part (prd 3.17.2, prd 3.22.7.5). Engineering value: Safari
 * keeps large Blobs in memory, so a large archive is split (at carousel boundaries) into parts that
 * are built and downloaded one at a time.
 */
export const ZIP_PART_MAX_BYTES = 1024 ** 3; // prd 3.22.7.5

/**
 * Expected bytes of one saved slide (4:5 / 3:4 / 1:1 at the source widths): the save-all estimate
 * `s × 1.5 MiB` (prd 3.22.7.2) and the size the ZIP part split is planned with (prd 3.22.7.5).
 */
export const SLIDE_ESTIMATE_BYTES = 1.5 * 1024 ** 2; // prd 3.22.7.2

/** Word of the multi-part archive name `<TripName> — часть {k}.zip` (prd 3.17.2). */
export const ZIP_PART_NAME_WORD = 'часть'; // prd 3.17.2

/** MIME type of a saved slide (`File` for Web Share, prd 3.22.7.1). */
export const SLIDE_MIME_TYPE = 'image/jpeg';
