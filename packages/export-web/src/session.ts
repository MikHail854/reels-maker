/**
 * Internals shared by the save functions (prd 3.22.7): the renderer session (caller-owned or an
 * own worker client released at the end, prd 3.13), the progress counter (prd 3.12.3) and writing
 * rendered carousels into a new sub-folder of a picked directory (prd 3.12.6).
 */
import type { Look } from '@trip-pack/core';
import { type LutUrls, createRendererWorkerClient } from '@trip-pack/render-web';

import { createTripFolder, writeDirectory } from './directory';
import type { ExportEntry, ExportProgress } from './entries';
import { toExportError, withDetails } from './errors';
import { type CarouselJob, type SlideJpegRenderer, renderCarousels } from './exportCarousels';
import type { DecodeSource, ExportSources } from './sources';

/**
 * Renderer used for the slides: a caller-owned one (e.g. the preview client, kept alive), or LUT
 * URLs (`@trip-pack/assets/luts/<id>.cube?url`, same-origin) for a worker client that the save
 * creates and terminates when it ends — also on cancel/error (prd 3.13).
 */
export type ExportRendererSource =
  { readonly renderer: SlideJpegRenderer } | { readonly lutUrls: LutUrls };

/** Options shared by every save target (one carousel or all of them). */
export type RenderInputs = ExportRendererSource & {
  /** Trip look of the effective plan (`TripPlan.look`). */
  readonly look: Look;
  /** Originals of every slide item. Read-only (prd 3.12.5). */
  readonly sources: ExportSources;
  /**
   * Slide source decoder. Required so the app wires the HEIC-capable media-web decoder explicitly
   * (Task 19); `createBrowserDecodeSource` covers browser-native formats only.
   */
  readonly decodeSource: DecodeSource;
  /** In-flight slide decode+render tasks (default `EXPORT_RENDER_CONCURRENCY`). */
  readonly renderConcurrency?: number;
  readonly signal?: AbortSignal;
  /** Slides done / total (prd 3.12.3, prd 3.22.7.2); called once with `done = 0` at the start. */
  readonly onProgress?: (progress: ExportProgress) => void;
};

/** Result of a save into a picked directory. */
export type DirectoryExportResult = {
  /** Final name of the created folder (may carry a ` (n)` suffix, prd 3.12.6). */
  readonly folderName: string;
  readonly fileCount: number;
};

/** An open render session: the signal and the renderer, released by `release`. */
export type Session = {
  readonly signal: AbortSignal;
  readonly renderer: SlideJpegRenderer;
  readonly release: () => void;
};

/** Opens a session; an own worker client is created only for `lutUrls`. */
export function openSession(
  source: ExportRendererSource,
  signal: AbortSignal = new AbortController().signal,
): Session {
  if ('renderer' in source) return { signal, renderer: source.renderer, release: () => {} };
  const client = createRendererWorkerClient({ lutUrls: source.lutUrls });
  return { signal, renderer: client, release: () => client.dispose() };
}

/** Reports `{ done: 0, total }` now and returns the "one more file written" callback. */
export function progressCounter(
  onProgress: ((progress: ExportProgress) => void) | undefined,
  total: number,
): () => void {
  let done = 0;
  onProgress?.({ done, total });
  return () => {
    done += 1;
    onProgress?.({ done, total });
  };
}

/** Rendered JPEG entries `<NN title>/NN.jpg` of `jobs` in the session. */
export function renderJobs(
  jobs: ReadonlyArray<CarouselJob>,
  inputs: RenderInputs,
  session: Session,
): AsyncGenerator<ExportEntry> {
  return renderCarousels(jobs, {
    renderer: session.renderer,
    decodeSource: inputs.decodeSource,
    sources: inputs.sources,
    look: inputs.look,
    signal: session.signal,
    ...(inputs.renderConcurrency === undefined ? {} : { concurrency: inputs.renderConcurrency }),
  });
}

/**
 * Creates a new sub-folder `name` (or `name (2)`…, prd 3.12.6) of `directory` and writes `entries`
 * into it, counting `total` files. Partially written files stay on cancel/error (prd 3.12.3).
 *
 * @throws AppError `E_CANCELLED`, `E_EXPORT_FAILED`, `E_OUT_OF_MEMORY`, `E_INTERNAL`. Once the
 *   folder exists, `E_CANCELLED` / `E_EXPORT_FAILED` carry `details.folderName` (its final name).
 */
export async function writeIntoNewFolder(
  directory: FileSystemDirectoryHandle,
  name: string,
  entries: (session: Session) => AsyncIterable<ExportEntry>,
  total: number,
  inputs: RenderInputs,
): Promise<DirectoryExportResult> {
  const session = openSession(inputs, inputs.signal);
  let folderName: string | null = null;
  try {
    const onEntryWritten = progressCounter(inputs.onProgress, total);
    const folder = await createTripFolder(directory, name, session.signal);
    folderName = folder.name;
    await writeDirectory(folder.handle, entries(session), {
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
