/**
 * What a save-all will write (prd 3.22.7.2): carousels, slides, the size estimate and the ZIP part
 * count, shown in the dialog before the user starts. Counts follow export-web exactly
 * (`listCarousels` jobs, `planZipParts`). The full save dialog is Task 64.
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

/** Size unit of {@link sizeParts}: whole MiB below 1 GiB, else GiB with one decimal. */
export type SizeUnit = 'mb' | 'gb';

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

/**
 * Human size of `bytes` for the summary (prd 3.22.7.2), binary units like the 1 GiB part limit:
 * below 1 GiB whole MiB (at least 1 for a non-empty size), else GiB with one decimal and a comma
 * (ru). The unit label comes from the dictionary.
 */
export function sizeParts(bytes: number): { readonly value: string; readonly unit: SizeUnit } {
  const mb = Math.round(bytes / MIB);
  if (mb < 1024) return { value: String(bytes > 0 ? Math.max(1, mb) : 0), unit: 'mb' };
  return { value: (bytes / GIB).toFixed(1).replace('.', ','), unit: 'gb' };
}
