/**
 * «Сохранить все» (prd 3.22.7.2–3.22.7.3, prd 3.22.7.5): every carousel to be saved →
 * `<TripName>/<NN title>/NN.jpg` in a picked directory, or in ZIP parts split at carousel
 * boundaries and built one at a time on demand (flow of prd 3.17.2). No originals (prd 3.22.7.5).
 */
import { ZIP_PART_MAX_BYTES } from './constants';
import type { ExportProgress } from './entries';
import { toExportError } from './errors';
import { type CarouselJob, countSlides } from './exportCarousels';
import { sanitizeTripName } from './naming';
import {
  type DirectoryExportResult,
  type RenderInputs,
  openSession,
  progressCounter,
  renderJobs,
  writeIntoNewFolder,
} from './session';
import { writeZip } from './zip';
import { type PartRange, planZipParts, zipPartFileName } from './zipParts';

export type { DirectoryExportResult, ExportRendererSource, RenderInputs } from './session';

/** Options of a save-all (both targets). */
export type ExportTripOptions = RenderInputs & {
  /** Carousels to save in publication order (`listCarousels`; excluded ones already left out). */
  readonly carousels: ReadonlyArray<CarouselJob>;
  /** `<TripName>` (prd 3.22.7.4); sanitized for the file system. */
  readonly tripName: string;
};

/** Options of {@link startZipExport}. */
export type ZipExportOptions = ExportTripOptions & {
  /** File data limit of a part (default `ZIP_PART_MAX_BYTES`, prd 3.22.7.5); smaller in tests. */
  readonly maxPartBytes?: number;
};

/** One built ZIP part (prd 3.22.7.5). */
export type ZipPartResult = {
  readonly blob: Blob;
  /** `<TripName>.zip`, or `<TripName> — часть {k}.zip` when there are several parts. */
  readonly fileName: string;
  /** Files (slides) in this part. */
  readonly fileCount: number;
  /** 1-based part number. */
  readonly index: number;
  /** Parts in total (planned before rendering, prd 3.22.7.5). */
  readonly partCount: number;
};

/** Options of {@link NextZipPart}. */
export type NextZipPartOptions = {
  readonly signal?: AbortSignal;
  /** Slides of this part done / total; called once with `done = 0` at the start. */
  readonly onProgress?: (progress: ExportProgress) => void;
};

/**
 * Builds the next part (renders its carousels with the renderer source and decoder of the
 * export). Calling it again rebuilds the same part (e.g. after a cancel).
 */
export type NextZipPart = (options?: NextZipPartOptions) => Promise<ZipPartStep>;

/**
 * A built part and the builder of the next one (`null` after the last part). The Blob lives in
 * `part` only: drop the step once its download started so the Blob can be released (prd 3.17.2).
 */
export type ZipPartStep = {
  readonly part: ZipPartResult;
  readonly next: NextZipPart | null;
};

/** Options of {@link exportTripToDirectory}. */
export type DirectoryExportOptions = ExportTripOptions & {
  /** Picked target directory (`pickExportDirectory`). */
  readonly directory: FileSystemDirectoryHandle;
};

/** Inputs shared by every part of one ZIP export. */
type ZipPlan = {
  readonly options: ZipExportOptions;
  readonly rootName: string;
  readonly ranges: ReadonlyArray<PartRange>;
};

/** Renders and packs part `index` (1-based) of `zip`. */
async function buildPart(
  zip: ZipPlan,
  index: number,
  run: NextZipPartOptions,
): Promise<ZipPartStep> {
  const range = zip.ranges[index - 1] ?? { start: 0, end: 0 };
  const jobs = zip.options.carousels.slice(range.start, range.end);
  const session = openSession(zip.options, run.signal);
  try {
    const count = countSlides(jobs);
    const tick = progressCounter(run.onProgress, count);
    const blob = await writeZip(renderJobs(jobs, zip.options, session), zip.rootName, {
      signal: session.signal,
      onEntryWritten: tick,
    });
    const partCount = zip.ranges.length;
    const fileName = zipPartFileName(zip.rootName, index, partCount);
    const part = { blob, fileName, fileCount: count, index, partCount };
    return { part, next: index < partCount ? nextPartOf(zip, index + 1) : null };
  } catch (error) {
    throw toExportError(error, session.signal);
  } finally {
    session.release();
  }
}

function nextPartOf(zip: ZipPlan, index: number): NextZipPart {
  return (run = {}) => buildPart(zip, index, run);
}

/**
 * Starts a save-all ZIP (prd 3.22.7.2–3.22.7.3, prd 3.22.7.5) and builds part 1. Entries are
 * `<TripName>/<NN title>/NN.jpg`, stored. The carousels are split into parts at carousel
 * boundaries by their estimated size (`planZipParts`); each part is a standalone ZIP with the same
 * root folder and is rendered only when it is built — part 1 now, the rest one at a time on demand
 * by `next` (prd 3.17.2 flow). A renderer worker the export creates lives only while a part is
 * built. Progress counts the slides of the part being built.
 *
 * @throws AppError `E_CANCELLED` (signal; workers terminated first), `E_EXPORT_FAILED` (e.g.
 *   `decode_failed` with `details.itemId`), `E_OUT_OF_MEMORY`, `E_INTERNAL`
 */
export function startZipExport(options: ZipExportOptions): Promise<ZipPartStep> {
  const zip: ZipPlan = {
    options,
    rootName: sanitizeTripName(options.tripName),
    ranges: planZipParts(options.carousels, options.maxPartBytes ?? ZIP_PART_MAX_BYTES),
  };
  return buildPart(zip, 1, {
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
  });
}

/**
 * Writes every carousel into a new `<TripName>` sub-folder of `directory` as
 * `<NN title>/NN.jpg` (prd 3.22.7.3, safety prd 3.12.6). Source files are only read (prd 3.12.5).
 * Partially written files stay on cancel/error (prd 3.12.3).
 *
 * @throws AppError `E_CANCELLED`, `E_EXPORT_FAILED`, `E_OUT_OF_MEMORY`, `E_INTERNAL`. Once the trip
 *   folder exists, `E_CANCELLED` / `E_EXPORT_FAILED` carry `details.folderName` (its final name), so
 *   the UI can tell the user where the partially written files are (prd 3.12.3).
 */
export function exportTripToDirectory(
  options: DirectoryExportOptions,
): Promise<DirectoryExportResult> {
  return writeIntoNewFolder(
    options.directory,
    sanitizeTripName(options.tripName),
    (session) => renderJobs(options.carousels, options, session),
    countSlides(options.carousels),
    options,
  );
}
