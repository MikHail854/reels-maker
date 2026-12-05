/**
 * Export orchestration (prd 3.12): carousels → ZIP, or carousels (+ sorted originals) → directory.
 */
import type { TripPlan } from '@trip-pack/core';
import { type LutUrls, createRendererWorkerClient } from '@trip-pack/render-web';

import { createTripFolder, writeDirectory } from './directory';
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

function progressCounter(options: ExportTripOptions, total: number): () => void {
  let done = 0;
  options.onProgress?.({ done, total });
  return () => {
    done += 1;
    options.onProgress?.({ done, total });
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

/**
 * Exports the carousels as one stored ZIP `<TripName>/carousels/NN_<title>/NN.jpg`
 * (prd 2.4, prd 3.12.1). Originals are never put into the ZIP (prd 3.12.2: directory only).
 *
 * @throws AppError `E_CANCELLED` (signal; workers terminated first), `E_EXPORT_FAILED`,
 *   `E_OUT_OF_MEMORY`, `E_INTERNAL`
 */
export async function exportTripToZip(options: ExportTripOptions): Promise<ZipExportResult> {
  const session = openSession(options);
  try {
    const rootName = sanitizeTripName(options.tripName);
    const { entries, count } = carouselEntries(options, session);
    const onEntryWritten = progressCounter(options, count);
    const blob = await writeZip(entries, rootName, { signal: session.signal, onEntryWritten });
    return { blob, fileName: `${rootName}.zip`, fileCount: count };
  } catch (error) {
    throw toExportError(error, session.signal);
  } finally {
    session.release();
  }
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
    const onEntryWritten = progressCounter(options, total);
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
