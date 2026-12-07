/** Folder title of the trip summary carousel: `carousels/00_Итоги поездки/` (prd 2.4). */
export const SUMMARY_FOLDER_TITLE = 'Итоги поездки'; // prd 2.4

/** Number prefix of the summary carousel folder (prd 2.4). */
export const SUMMARY_FOLDER_NUMBER = 0; // prd 2.4

/** Sub-folder of the trip folder with the carousel JPEGs (prd 2.4). */
export const CAROUSELS_FOLDER = 'carousels'; // prd 2.4

/** Sub-folder of the trip folder with the sorted originals (prd 2.4). */
export const ORIGINALS_FOLDER = 'originals'; // prd 2.4

/** Prefix of the default trip name `Trip_<dateFrom>_<dateTo>` (prd 2.4). */
export const TRIP_NAME_PREFIX = 'Trip'; // prd 2.4

/** Minimal width of the `NN` number prefixes (`01_…`, `01.jpg`) (prd 2.4). */
export const NUMBER_PREFIX_MIN_DIGITS = 2; // prd 2.4

/**
 * Length caps (Unicode code points) of generated names. Engineering values, not PRD numbers.
 * Worst-case path relative to the picked folder:
 * `<trip ≤ 60 + " (nnnn)" 7>/originals/<NNN_ 4 + title ≤ 40>/<file ≤ 100 + " (nn)" 5>` =
 * 67 + 1 + 9 + 1 + 44 + 1 + 105 = 228 code points — the longest of the two trees (`carousels/…/NN.jpg`
 * is shorter). Code points outside the BMP count twice in UTF-16, but such titles are short in
 * practice; the remainder of the Windows 260-char `MAX_PATH` is left for the picked folder itself
 * only when it is short, so these caps are a mitigation, not a guarantee.
 */
export const MAX_TRIP_NAME_LENGTH = 60;
/** Cap of the chapter-title part of a folder name (see {@link MAX_TRIP_NAME_LENGTH}). */
export const MAX_TITLE_LENGTH = 40;
/** Cap of an original's file name, extension included (see {@link MAX_TRIP_NAME_LENGTH}). */
export const MAX_FILE_NAME_LENGTH = 100;

/**
 * Slides decoded/rendered at the same time during export. Bounds memory (one downscaled source
 * bitmap per in-flight slide, planning §3: no HEIC memory peak) and keeps the renderer worker
 * busy while the next source decodes (the worker client has no backpressure). Engineering value.
 */
export const EXPORT_RENDER_CONCURRENCY = 2;

/** Upper bound of ` (n)` suffix attempts when a trip folder name is taken (prd 3.12.6). */
export const MAX_NAME_SUFFIX = 10_000;

/**
 * Most file data (bytes) of one ZIP part (prd 3.17.2). Engineering value: Safari keeps large Blobs
 * in memory, so the archive is split into parts that are built and downloaded one at a time.
 */
export const ZIP_PART_MAX_BYTES = 1024 ** 3; // prd 3.17.2

/** Expected bytes of one carousel slide, for the part count estimate before saving (prd 3.17.2). */
export const SLIDE_BYTES_ESTIMATE = 3 * 1024 ** 2; // prd 3.17.2

/** Word of the multi-part archive name `<TripName> — часть {k}.zip` (prd 3.17.2). */
export const ZIP_PART_NAME_WORD = 'часть'; // prd 3.17.2
