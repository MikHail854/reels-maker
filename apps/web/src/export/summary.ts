/**
 * What an export will write (prd 2.4, prd 3.12): carousels, slides and sorted originals, shown in
 * the export dialog before the user starts. Counts follow export-web exactly (`listCarousels`,
 * `listOriginals`).
 */
import type { TripPlan } from '@trip-pack/core';
import { countSlides, listCarousels } from '@trip-pack/export-web';

/** Export target chosen in the dialog. */
export type ExportTarget = 'zip' | 'directory';

/** Choices of the export dialog. */
export type ExportChoice = {
  readonly target: ExportTarget;
  /** Sorted originals by chapter (prd 3.12.2): directory only. */
  readonly originals: boolean;
  /** Videos with the originals (prd 2.4: toggle, default on). */
  readonly includeVideos: boolean;
};

/** Counts of what will be saved. */
export type ExportSummary = {
  /** Carousels written (summary + chapters with a carousel, minus the skipped ones). */
  readonly carousels: number;
  /** JPEG slides over those carousels (= carousel output files). */
  readonly slides: number;
  /** Carousels the user excluded from export (`excludedFromExport`, prd 2.3). */
  readonly skippedCarousels: number;
  /** Original files copied (0 unless directory + originals). */
  readonly originals: number;
  /** Output files in total = progress total (prd 3.12.3). */
  readonly files: number;
};

/** Sorted originals are written only into a directory (prd 2.4, prd 3.12.2). */
export function writesOriginals(choice: ExportChoice): boolean {
  return choice.target === 'directory' && choice.originals;
}

function originalsCount(plan: TripPlan, includeVideos: boolean): number {
  return plan.chapters.reduce(
    (sum, c) => sum + c.itemIds.length + (includeVideos ? c.videoIds.length : 0),
    0,
  );
}

/**
 * Counts what `choice` will write for the effective `plan` (prd 2.4): carousels not in
 * `skipCarousels` and their slides; kept photos (+ videos when `includeVideos`) of every chapter
 * when originals are written (excluded items are never copied, prd 3.12.2).
 */
export function exportSummary(
  plan: TripPlan,
  skipCarousels: ReadonlySet<string>,
  choice: ExportChoice,
): ExportSummary {
  const all = listCarousels(plan);
  const jobs = listCarousels(plan, skipCarousels);
  const slides = countSlides(jobs);
  const originals = writesOriginals(choice) ? originalsCount(plan, choice.includeVideos) : 0;
  return {
    carousels: jobs.length,
    slides,
    skippedCarousels: all.length - jobs.length,
    originals,
    files: slides + originals,
  };
}
