/**
 * What a save-all will write (prd 3.22.7.2): carousels, slides, the size estimate and the ZIP part
 * count, shown in the save-all dialog before the user starts. Counts follow export-web exactly
 * (`listCarousels` jobs, `planZipParts`).
 */
import {
  type CarouselJob,
  countSlides,
  estimateSlidesBytes,
  planZipParts,
} from '@trip-pack/export-web';

/** Save target (by capability: a folder when `showDirectoryPicker` exists, else a ZIP). */
export type ExportTarget = 'zip' | 'directory';

/** Choices of the save dialog. */
export type ExportChoice = {
  readonly target: ExportTarget;
};

/** Counts of what will be saved. */
export type ExportSummary = {
  /** Carousels written (in publication order, the excluded ones left out). */
  readonly carousels: number;
  /** JPEG slides over those carousels (= output files). */
  readonly slides: number;
  /** Carousels the user excluded from saving (`excludedFromExport`). */
  readonly skippedCarousels: number;
  /** Estimated bytes `slides × 1.5 MiB` (prd 3.22.7.2). */
  readonly estimatedBytes: number;
  /** ZIP parts split at carousel boundaries (prd 3.22.7.5); 1 for a folder. */
  readonly zipParts: number;
  /** Output files in total = progress total (prd 3.12.3). */
  readonly files: number;
};

/**
 * Counts what saving `jobs` (export-web `listCarousels`) to `choice.target` writes
 * (prd 3.22.7.2, prd 3.22.7.5); `skippedCarousels` = carousels excluded from saving.
 */
export function exportSummary(
  jobs: ReadonlyArray<CarouselJob>,
  skippedCarousels: number,
  choice: ExportChoice,
): ExportSummary {
  const slides = countSlides(jobs);
  return {
    carousels: jobs.length,
    slides,
    skippedCarousels,
    estimatedBytes: estimateSlidesBytes(slides),
    zipParts: choice.target === 'zip' ? planZipParts(jobs).length : 1,
    files: slides,
  };
}

const MIB = 1024 ** 2;

/** Step of the shown size estimate (prd 3.22.7.2: «≈ {MB} МБ» rounded to 10 MB). */
export const ESTIMATE_STEP_MB = 10; // prd 3.22.7.2

/**
 * Megabytes (MiB, like the 1 GiB part limit) of the estimate `bytes`, rounded to
 * {@link ESTIMATE_STEP_MB} (prd 3.22.7.2); a non-empty estimate shows at least one step.
 */
export function estimateMegabytes(bytes: number): number {
  if (bytes <= 0) return 0;
  const rounded = Math.round(bytes / MIB / ESTIMATE_STEP_MB) * ESTIMATE_STEP_MB;
  return Math.max(ESTIMATE_STEP_MB, rounded);
}
