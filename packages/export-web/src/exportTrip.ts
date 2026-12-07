/**
 * Export orchestration (prd 3.12, prd 3.17.2): carousels (+ sorted originals) → ZIP parts, or
 * carousels (+ sorted originals) → directory.
 */
import type { TripPlan } from '@trip-pack/core';
import { type LutUrls, createRendererWorkerClient } from '@trip-pack/render-web';

import { createTripFolder, writeDirectory } from './directory';
import { SLIDE_BYTES_ESTIMATE, ZIP_PART_MAX_BYTES } from './constants';
import type { ExportEntry, ExportProgress } from './entries';
import { toExportError, withDetails } from './errors';
import {
  type SlideJpegRenderer,
  countSlides,
  listCarousels,
  renderCarousels,
} from './exportCarousels';
import { listOriginals } from './exportOriginals';
import { sanitizeTripName } from './naming';
import type { DecodeSource, ExportSources } from './sources';
import { writeZip } from './zip';
import { type PartRange, splitZipParts, zipPartFileName } from './zipParts';

/**
 * Renderer used for the slides: a caller-owned one (e.g. the preview client, kept alive), or LUT
 * URLs (`@trip-pack/assets/luts/<id>.cube?url`, same-origin) for a worker client that the export
 * creates and terminates when it ends — also on cancel/error (prd 3.13).
 */
export type ExportRendererSource =
  { readonly renderer: SlideJpegRenderer } | { readonly lutUrls: LutUrls };

/** Options shared by both export targets. */
export type ExportTripOptions = ExportRendererSource & {
  /** Effective plan (user overrides already applied, prd 2.3). */
  readonly plan: TripPlan;
  /** Originals of every item the plan references. Read-only (prd 3.12.5). */
  readonly sources: ExportSources;
  /** `<TripName>` (prd 2.4; default from `defaultTripName`); sanitized for the file system. */
  readonly tripName: string;
  /** Carousels the user excluded from export (`excludedFromExport`): chapter ids / `summary`. */
  readonly skipCarousels?: ReadonlySet<string>;
  /**
   * Slide source decoder. Required so the app wires the HEIC-capable media-web decoder explicitly
   * (Task 19); `createBrowserDecodeSource` covers browser-native formats only.
   */
  readonly decodeSource: DecodeSource;
  /** In-flight slide decode+render tasks (default `EXPORT_RENDER_CONCURRENCY`). */
  readonly renderConcurrency?: number;
  readonly signal?: AbortSignal;
  /** Output files done / total (prd 3.12.3); called once with `done = 0` at the start. */
  readonly onProgress?: (progress: ExportProgress) => void;
};

/** Result of {@link exportTripToZip}. */
export type ZipExportResult = {
  readonly blob: Blob;
  /** Suggested download name `<TripName>.zip`. */
  readonly fileName: string;
  readonly fileCount: number;
};

/** Options of {@link startZipExport}. */
export type ZipExportOptions = ExportTripOptions & {
  /** Sorted originals in the ZIP (prd 3.17.2); `null`/absent = carousels only (always one part). */
  readonly originals?: { readonly includeVideos: boolean } | null;
  /** File data limit of a part (default `ZIP_PART_MAX_BYTES`, prd 3.17.2); smaller in tests. */
  readonly maxPartBytes?: number;
};

/** One built ZIP part (prd 3.17.2). */
export type ZipPartResult = {
  readonly blob: Blob;
  /** `<TripName>.zip`, or `<TripName> — часть {k}.zip` when there are several parts. */
  readonly fileName: string;
  /** Files in this part. */
  readonly fileCount: number;
  /** 1-based part number. */
  readonly index: number;
  /** Parts in total (known once part 1 is built: the split is deterministic). */
  readonly partCount: number;
};

/** Options of {@link NextZipPart}. */
export type NextZipPartOptions = {
  readonly signal?: AbortSignal;
  /** Files of this part done / total (prd 3.17.2); called once with `done = 0` at the start. */
  readonly onProgress?: (progress: ExportProgress) => void;
};

/**
 * Builds the next part from the originals' `File`s only (no rendering). Calling it again rebuilds
 * the same part (e.g. after a cancel).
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
  /** Sorted originals (prd 3.12.2); `null`/absent = carousels only. */
  readonly originals?: { readonly includeVideos: boolean } | null;
};

/** Result of {@link exportTripToDirectory}. */
export type DirectoryExportResult = {
  /** Final name of the created trip folder (may carry a ` (n)` suffix, prd 3.12.6). */
  readonly folderName: string;
  readonly fileCount: number;
};

type Session = {
  readonly signal: AbortSignal;
  readonly renderer: SlideJpegRenderer;
  readonly release: () => void;
};

function openSession(options: ExportTripOptions): Session {
  const signal = options.signal ?? new AbortController().signal;
  if ('renderer' in options) return { signal, renderer: options.renderer, release: () => {} };
  const client = createRendererWorkerClient({ lutUrls: options.lutUrls });
  return { signal, renderer: client, release: () => client.dispose() };
}

type ProgressCounter = {
  /** One more file written. */
  readonly tick: () => void;
  /** Corrects the total (part 1: once the real slide sizes fixed its originals, prd 3.17.2). */
  readonly setTotal: (total: number) => void;
};

function progressCounter(
  onProgress: ((progress: ExportProgress) => void) | undefined,
  initialTotal: number,
): ProgressCounter {
  let done = 0;
  let total = initialTotal;
  onProgress?.({ done, total });
  return {
    tick: () => {
      done += 1;
      onProgress?.({ done, total });
    },
    setTotal: (value) => {
      if (value === total) return;
      total = value;
      onProgress?.({ done, total });
    },
  };
}

async function* concat(
  ...parts: ReadonlyArray<AsyncIterable<ExportEntry> | Iterable<ExportEntry>>
): AsyncGenerator<ExportEntry> {
  for (const part of parts) yield* part;
}

function carouselEntries(options: ExportTripOptions, session: Session) {
  const jobs = listCarousels(options.plan, options.skipCarousels);
  const entries = renderCarousels(jobs, {
    renderer: session.renderer,
    decodeSource: options.decodeSource,
    sources: options.sources,
    look: options.plan.look,
    signal: session.signal,
    ...(options.renderConcurrency === undefined ? {} : { concurrency: options.renderConcurrency }),
  });
  return { entries, count: countSlides(jobs) };
}

/** Inputs shared by every part of one ZIP export. */
type ZipPlan = {
  readonly rootName: string;
  readonly originals: ReadonlyArray<ExportEntry>;
  readonly sizesBytes: ReadonlyArray<number>;
  readonly maxPartBytes: number;
};

function zipPlanOf(options: ZipExportOptions): ZipPlan {
  const originals =
    options.originals == null
      ? []
      : listOriginals(options.plan, options.sources, options.originals);
  return {
    rootName: sanitizeTripName(options.tripName),
    originals,
    sizesBytes: originals.map((entry) => entry.data.size),
    maxPartBytes: options.maxPartBytes ?? ZIP_PART_MAX_BYTES,
  };
}

/** Builder of part `index` (≥ 2) = originals `ranges[index - 1]`; `null` past the last part. */
function nextPartOf(zip: ZipPlan, ranges: ReadonlyArray<PartRange>, index: number) {
  const range = ranges[index - 1];
  if (range === undefined) return null;
  const build: NextZipPart = async (options = {}) => {
    const signal = options.signal ?? new AbortController().signal;
    try {
      const entries = zip.originals.slice(range.start, range.end);
      const { tick } = progressCounter(options.onProgress, entries.length);
      const blob = await writeZip(entries, zip.rootName, { signal, onEntryWritten: tick });
      const fileName = zipPartFileName(zip.rootName, index, ranges.length);
      const part = { blob, fileName, fileCount: entries.length, index, partCount: ranges.length };
      return { part, next: nextPartOf(zip, ranges, index + 1) };
    } catch (error) {
      throw toExportError(error, signal);
    }
  };
  return build;
}

/**
 * Starts a ZIP export (prd 2.4, prd 3.12.1, prd 3.17.2) and builds part 1: every carousel slide
 * `<TripName>/carousels/NN_<title>/NN.jpg`, then (when `originals` is set) the sorted originals
 * `<TripName>/originals/NN_<title>/<fileName>` chapter by chapter while they fit into
 * `maxPartBytes` (greedy, {@link splitZipParts}). The rest goes into the following parts, built one
 * at a time on demand by `next` — each a standalone ZIP with the same root folder. The renderer
 * (its worker) is released once part 1 is built: later parts copy `File`s only. Progress counts
 * the files of part 1; its total is corrected once the slides' real sizes fixed the split.
 *
 * @throws AppError `E_CANCELLED` (signal; workers terminated first), `E_EXPORT_FAILED` (e.g.
 *   `source_unreadable` with `details.path`), `E_OUT_OF_MEMORY`, `E_INTERNAL`
 */
export async function startZipExport(options: ZipExportOptions): Promise<ZipPartStep> {
  const session = openSession(options);
  try {
    const zip = zipPlanOf(options);
    const { entries: slides, count } = carouselEntries(options, session);
    const estimate = { files: count, bytes: count * SLIDE_BYTES_ESTIMATE };
    const estimated = splitZipParts(zip.sizesBytes, estimate, zip.maxPartBytes)[0]?.end ?? 0;
    const progress = progressCounter(options.onProgress, count + estimated);
    let ranges: PartRange[] = [];
    async function* part1(): AsyncGenerator<ExportEntry> {
      const fill = { files: 0, bytes: 0 };
      for await (const entry of slides) {
        fill.files += 1;
        fill.bytes += entry.data.size;
        yield entry;
      }
      ranges = splitZipParts(zip.sizesBytes, fill, zip.maxPartBytes);
      const end = ranges[0]?.end ?? 0;
      progress.setTotal(fill.files + end);
      yield* zip.originals.slice(0, end);
    }
    const blob = await writeZip(part1(), zip.rootName, {
      signal: session.signal,
      onEntryWritten: progress.tick,
    });
    const first = ranges[0] ?? { start: 0, end: 0 };
    const fileName = zipPartFileName(zip.rootName, 1, ranges.length);
    const fileCount = count + first.end;
    const part = { blob, fileName, fileCount, index: 1, partCount: ranges.length };
    return { part, next: nextPartOf(zip, ranges, 2) };
  } catch (error) {
    throw toExportError(error, session.signal);
  } finally {
    session.release();
  }
}

/**
 * Exports the carousels only as one stored ZIP `<TripName>/carousels/NN_<title>/NN.jpg`
 * (prd 2.4, prd 3.12.1) — {@link startZipExport} without originals, which is always one part.
 *
 * @throws AppError `E_CANCELLED` (signal; workers terminated first), `E_EXPORT_FAILED`,
 *   `E_OUT_OF_MEMORY`, `E_INTERNAL`
 */
export async function exportTripToZip(options: ExportTripOptions): Promise<ZipExportResult> {
  const { part } = await startZipExport({ ...options, originals: null });
  return { blob: part.blob, fileName: part.fileName, fileCount: part.fileCount };
}

/**
 * Writes the carousels (and, when `originals` is set, the sorted originals — prd 3.12.2) into a new
 * `<TripName>` sub-folder of `directory` (prd 3.12.6). Source files are only read (prd 3.12.5).
 * Partially written files stay on cancel/error (prd 3.12.3).
 *
 * @throws AppError `E_CANCELLED`, `E_EXPORT_FAILED`, `E_OUT_OF_MEMORY`, `E_INTERNAL`. Once the trip
 *   folder exists, `E_CANCELLED` / `E_EXPORT_FAILED` carry `details.folderName` (its final name), so
 *   the UI can tell the user where the partially written files are (prd 3.12.3).
 */
export async function exportTripToDirectory(
  options: DirectoryExportOptions,
): Promise<DirectoryExportResult> {
  const session = openSession(options);
  let folderName: string | null = null;
  try {
    const originals =
      options.originals == null
        ? []
        : listOriginals(options.plan, options.sources, options.originals);
    const carousels = carouselEntries(options, session);
    const total = carousels.count + originals.length;
    const onEntryWritten = progressCounter(options.onProgress, total).tick;
    const tripName = sanitizeTripName(options.tripName);
    const folder = await createTripFolder(options.directory, tripName, session.signal);
    folderName = folder.name;
    await writeDirectory(folder.handle, concat(carousels.entries, originals), {
      signal: session.signal,
      onEntryWritten,
    });
    return { folderName: folder.name, fileCount: total };
  } catch (error) {
    const mapped = toExportError(error, session.signal);
    const partial = mapped.code === 'E_CANCELLED' || mapped.code === 'E_EXPORT_FAILED';
    throw folderName !== null && partial ? withDetails(mapped, { folderName }) : mapped;
  } finally {
    session.release();
  }
}
