/**
 * What an export will write (prd 2.4, prd 3.12): carousels, slides and sorted originals, shown in
 * the export dialog before the user starts. Counts follow export-web exactly (`listCarousels`,
 * `listOriginals`).
 */
import type { TripPlan } from '@trip-pack/core';
import { countSlides, estimateZipParts, listCarousels } from '@trip-pack/export-web';

/** Export target chosen in the dialog. */
export type ExportTarget = 'zip' | 'directory';

/** Choices of the export dialog. */
export type ExportChoice = {
  readonly target: ExportTarget;
  /** Sorted originals by chapter (prd 3.12.2, prd 3.17.2: both targets, default on). */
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
  /** Original files copied (0 when the originals are off). */
  readonly originals: number;
  /** Bytes of those originals (prd 3.17.2: shown before saving). */
  readonly originalsBytes: number;
  /**
   * Estimated ZIP parts `≈ ceil((originalsBytes + slides · 3 MiB) / 1 GiB)` (prd 3.17.2); 1 for a
   * folder or without originals (slides alone always stay in part 1).
   */
  readonly zipParts: number;
  /** Output files in total = progress total (prd 3.12.3). */
  readonly files: number;
};

/** Sorted originals go into either target when switched on (prd 3.17.2). */
export function writesOriginals(choice: ExportChoice): boolean {
  return choice.originals;
}

/** Size of an item's original in bytes (`MediaItem.sizeBytes`). */
export type OriginalSize = (itemId: string) => number;

function originalIds(plan: TripPlan, includeVideos: boolean): string[] {
  return plan.chapters.flatMap((c) => (includeVideos ? [...c.itemIds, ...c.videoIds] : c.itemIds));
}

/**
 * Counts what `choice` will write for the effective `plan` (prd 2.4): carousels not in
 * `skipCarousels` and their slides; kept photos (+ videos when `includeVideos`) of every chapter
 * when originals are written (excluded items are never copied, prd 3.12.2), their total size and,
 * for a ZIP, the estimated part count (prd 3.17.2).
 */
export function exportSummary(
  plan: TripPlan,
  skipCarousels: ReadonlySet<string>,
  choice: ExportChoice,
  sizeOf: OriginalSize = () => 0,
): ExportSummary {
  const all = listCarousels(plan);
  const jobs = listCarousels(plan, skipCarousels);
  const slides = countSlides(jobs);
  const ids = writesOriginals(choice) ? originalIds(plan, choice.includeVideos) : [];
  const originalsBytes = ids.reduce((sum, id) => sum + sizeOf(id), 0);
  return {
    carousels: jobs.length,
    slides,
    skippedCarousels: all.length - jobs.length,
    originals: ids.length,
    originalsBytes,
    zipParts:
      choice.target === 'zip' && ids.length > 0 ? estimateZipParts(originalsBytes, slides) : 1,
    files: slides + ids.length,
  };
}

/** Size unit of {@link sizeParts}: whole MiB below 1 GiB, else GiB with one decimal. */
export type SizeUnit = 'mb' | 'gb';

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

/**
 * Human size of `bytes` for the summary (prd 3.17.2), binary units like the 1 GiB part limit:
 * below 1 GiB whole MiB (at least 1 for a non-empty size), else GiB with one decimal and a comma
 * (ru). The unit label comes from the dictionary.
 */
export function sizeParts(bytes: number): { readonly value: string; readonly unit: SizeUnit } {
  const mb = Math.round(bytes / MIB);
  if (mb < 1024) return { value: String(bytes > 0 ? Math.max(1, mb) : 0), unit: 'mb' };
  return { value: (bytes / GIB).toFixed(1).replace('.', ','), unit: 'gb' };
}
