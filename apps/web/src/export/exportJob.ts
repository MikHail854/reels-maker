/**
 * Save runs of the app (prd 3.22.7): one carousel (`runCarouselSaveJob`, prd 3.22.7.1) or all of
 * them (`runExportJob`, prd 3.22.7.2–3.22.7.3, prd 3.22.7.5). Both build the sources and the
 * HEIC-capable decoder from the session, call export-web for the chosen target behind the app
 * error boundary (`runExport`) and always release the decoder's workers after each run (also on
 * cancel/error, prd 3.13). A ZIP is downloaded part by part (parts split at carousel boundaries):
 * part 1 automatically, each further part in two clicks — `nextPart` builds (renders) it, then
 * `PreparedZipPart.download` starts its download under a fresh user gesture (a build takes
 * seconds; the first click's activation would have expired and the browser would block the
 * download). Source files are only read (prd 3.12.5).
 */
import { AppError, type AppliedPlan } from '@trip-pack/core';
import {
  type CarouselJob,
  type ExportProgress,
  type RenderInputs,
  exportCarouselToDirectory,
  exportCarouselToZip,
  exportOneCarousel,
  exportSourcesFrom,
  exportTripToDirectory,
  startZipExport,
  type ZipPartResult,
  type ZipPartStep,
} from '@trip-pack/export-web';

import { type ExportDecoder, createExportDecoder, runExport } from '../pipeline/exportWiring';
import type { TripSession } from '../pipeline/session';
import { downloadBlob } from './download';
import { heicNativeOnce } from './heicNative';
import { LUT_URLS } from './lutUrls';

/** Where to write: a ZIP download, or a directory picked by the user (`pickExportDirectory`). */
export type ExportDestination =
  | { readonly kind: 'zip' }
  | { readonly kind: 'directory'; readonly directory: FileSystemDirectoryHandle };

/** Inputs of {@link runExportJob}. */
export type ExportJobInput = {
  readonly session: Pick<TripSession, 'items' | 'ingest'>;
  /** Effective plan (prd 2.3): its look is rendered. */
  readonly applied: AppliedPlan;
  /** Carousels to save in publication order (`saveCarouselJobs`, prd 3.22.7.3). */
  readonly carousels: ReadonlyArray<CarouselJob>;
  readonly tripName: string;
  readonly destination: ExportDestination;
  readonly signal: AbortSignal;
  readonly onProgress: (progress: ExportProgress) => void;
  /** Registers a cleanup with the app (store `trackResource`); returns its unregister. */
  readonly trackResource: (dispose: () => void) => () => void;
};

/** A downloaded ZIP part (prd 3.22.7.5), without its Blob (released once the download started). */
export type ZipPartInfo = {
  /** 1-based part number. */
  readonly index: number;
  readonly partCount: number;
  readonly fileName: string;
  /** Files in this part. */
  readonly fileCount: number;
};

/** Inputs of building the next ZIP part (a new run with its own signal and progress). */
export type NextPartInput = Pick<ExportJobInput, 'signal' | 'onProgress' | 'trackResource'>;

/**
 * A built ZIP part that is not downloaded yet (prd 3.22.7.5, flow of 3.17.2: «Скачать часть {k}»). It is the only
 * part held in memory; `download` (call it from a click) starts the download and drops it,
 * `release` drops it without a download. A store reset releases it too (`trackResource`).
 */
export type PreparedZipPart = {
  readonly part: ZipPartInfo;
  /**
   * Starts the download of the held part and returns the result of this run.
   *
   * @throws AppError `E_INTERNAL` when the part was already downloaded or released
   */
  readonly download: () => ExportJobResult;
  readonly release: () => void;
};

/** Builds the next ZIP part without downloading it (prd 3.17.2: «Подготовить часть {k}»). */
export type NextZipPartJob = (input: NextPartInput) => Promise<PreparedZipPart>;

/** Outcome of a finished export run (for a ZIP: of one part). */
export type ExportJobResult =
  | {
      readonly kind: 'zip';
      readonly part: ZipPartInfo;
      /** Files in the parts downloaded so far. */
      readonly totalFiles: number;
      /** Next part; null after the last one. */
      readonly nextPart: NextZipPartJob | null;
    }
  | { readonly kind: 'directory'; readonly folderName: string; readonly fileCount: number };

/** Starts the download of `blob`; its object URL is revoked by the timer or on reset (prd 3.13). */
function downloadBlobTracked(
  blob: Blob,
  fileName: string,
  trackResource: ExportJobInput['trackResource'],
): void {
  let untrackDownload: (() => void) | null = null;
  const revoke = downloadBlob(blob, fileName, {
    // a fired revoke leaves nothing to release on reset
    onRevoked: () => {
      untrackDownload?.();
    },
  });
  untrackDownload = trackResource(revoke);
}

/** Starts the download of a ZIP part (prd 3.22.7.5). */
function downloadPart(part: ZipPartResult, trackResource: ExportJobInput['trackResource']): void {
  downloadBlobTracked(part.blob, part.fileName, trackResource);
}

/** Holds the built part of `step` until its download is started from a click (prd 3.17.2). */
function preparedPart(
  step: ZipPartStep,
  filesBefore: number,
  decoder: ExportDecoder,
  trackResource: ExportJobInput['trackResource'],
): PreparedZipPart {
  let held: ZipPartStep | null = step;
  let untrack: () => void = () => undefined;
  const release = (): void => {
    held = null;
    untrack();
  };
  untrack = trackResource(() => {
    held = null;
  });
  const { index, partCount, fileName, fileCount } = step.part;
  return {
    part: { index, partCount, fileName, fileCount },
    release,
    download: () => {
      const current = held;
      if (current === null) throw new AppError('E_INTERNAL', 'ZIP part is no longer held');
      release();
      return zipStepResult(current, filesBefore, decoder, trackResource);
    },
  };
}

/**
 * Runs `work` behind the app error boundary with the decoder's workers tracked by the app and
 * released when the run ends (the decoder recreates them lazily for the next part, prd 3.13).
 */
function withDecoder<T>(
  decoder: ExportDecoder,
  trackResource: ExportJobInput['trackResource'],
  work: () => Promise<T>,
): Promise<T> {
  return runExport(async () => {
    const untrack = trackResource(decoder.dispose);
    try {
      return await work();
    } finally {
      untrack();
      decoder.dispose();
    }
  });
}

/**
 * Downloads the part of `step` and returns its result; the step (and so the part's Blob) is not
 * kept — only the builder of the next part, which renders that part's carousels on demand.
 */
function zipStepResult(
  step: ZipPartStep,
  filesBefore: number,
  decoder: ExportDecoder,
  trackResource: ExportJobInput['trackResource'],
): ExportJobResult {
  const { part, next } = step;
  downloadPart(part, trackResource);
  const totalFiles = filesBefore + part.fileCount;
  const nextPart: NextZipPartJob | null =
    next === null
      ? null
      : (input) =>
          withDecoder(decoder, input.trackResource, async () => {
            const following = await next({ signal: input.signal, onProgress: input.onProgress });
            return preparedPart(following, totalFiles, decoder, input.trackResource);
          });
  const { index, partCount, fileName, fileCount } = part;
  return { kind: 'zip', part: { index, partCount, fileName, fileCount }, totalFiles, nextPart };
}

/** Render inputs of a save run (everything but the carousels and the target). */
type RunInputs = Pick<ExportJobInput, 'session' | 'applied' | 'signal' | 'onProgress'>;

/**
 * Builds the render inputs of a run (sources, HEIC-capable decoder, LUTs) and runs `work` with
 * them behind the app error boundary; the decoder's workers are released when `work` ends.
 */
function withRenderInputs<T>(
  input: RunInputs,
  trackResource: ExportJobInput['trackResource'],
  work: (common: RenderInputs, decoder: ExportDecoder) => Promise<T>,
): Promise<T> {
  const { session, applied, signal, onProgress } = input;
  return runExport(async () => {
    const heicNative = await heicNativeOnce();
    const sources = exportSourcesFrom(session.items, session.ingest.files);
    const decoder = createExportDecoder(sources, session.items, heicNative);
    const common: RenderInputs = {
      look: applied.plan.look,
      sources,
      decodeSource: decoder.decodeSource,
      lutUrls: LUT_URLS,
      signal,
      onProgress,
    };
    return withDecoder(decoder, trackResource, () => work(common, decoder));
  });
}

/**
 * Runs the save and, for a ZIP, builds part 1 and starts its download (object URL revoked
 * afterwards); the following parts are built by the result's `nextPart` (prd 3.22.7.5).
 *
 * @throws AppError `E_CANCELLED` (signal; directory: `details.folderName` once the trip folder
 *   exists — partially written files stay, prd 3.12.3), `E_EXPORT_FAILED` (`details.reason`,
 *   prd 3.12.4), `E_OUT_OF_MEMORY`, `E_INTERNAL` (logged once with an error id)
 */
export function runExportJob(input: ExportJobInput): Promise<ExportJobResult> {
  const { destination, trackResource } = input;
  return withRenderInputs(input, trackResource, async (common, decoder) => {
    const trip = { ...common, carousels: input.carousels, tripName: input.tripName };
    if (destination.kind === 'zip') {
      const step = await startZipExport(trip);
      return zipStepResult(step, 0, decoder, trackResource);
    }
    const result = await exportTripToDirectory({ ...trip, directory: destination.directory });
    return { kind: 'directory', folderName: result.folderName, fileCount: result.fileCount };
  });
}

/**
 * Target of a per-carousel save (prd 3.22.7.1): slide files to share (step 2 is
 * `navigator.share` from a fresh click), a new sub-folder of a picked directory, or a ZIP.
 */
export type CarouselSaveDestination = { readonly kind: 'share' } | ExportDestination;

/** Inputs of {@link runCarouselSaveJob}. */
export type CarouselSaveInput = RunInputs & {
  /** The carousel (`saveCarouselJobs` entry). */
  readonly job: CarouselJob;
  readonly destination: CarouselSaveDestination;
  readonly trackResource: ExportJobInput['trackResource'];
};

/** Outcome of a per-carousel save. */
export type CarouselSaveResult =
  /** Rendered `01.jpg`… held for `navigator.share({ files })`; drop the array to release them. */
  | { readonly kind: 'files'; readonly files: ReadonlyArray<File> }
  | { readonly kind: 'directory'; readonly folderName: string; readonly fileCount: number }
  /** `<NN title>.zip`; its download has started. */
  | { readonly kind: 'zip'; readonly fileName: string; readonly fileCount: number };

/**
 * Saves one carousel (prd 3.22.7.1): renders its slides (3.17.1 sizes, the plan's format) into
 * JPEG files for sharing, into a new `<NN title>` sub-folder of the picked directory (prd 3.12.6:
 * ` (2)` on collision, nothing overwritten), or into `<NN title>.zip` whose download starts at
 * once. Source files are only read (prd 3.12.5).
 *
 * @throws AppError `E_CANCELLED` (signal; directory: `details.folderName` once the folder exists),
 *   `E_EXPORT_FAILED` (`details.reason`), `E_OUT_OF_MEMORY`, `E_INTERNAL` (logged once with an id)
 */
export function runCarouselSaveJob(input: CarouselSaveInput): Promise<CarouselSaveResult> {
  const { destination, job, trackResource } = input;
  return withRenderInputs(input, trackResource, async (common): Promise<CarouselSaveResult> => {
    const options = { ...common, job };
    if (destination.kind === 'share') {
      return { kind: 'files', files: await exportOneCarousel(options) };
    }
    if (destination.kind === 'directory') {
      const result = await exportCarouselToDirectory({
        ...options,
        directory: destination.directory,
      });
      return { kind: 'directory', folderName: result.folderName, fileCount: result.fileCount };
    }
    const zip = await exportCarouselToZip(options);
    downloadBlobTracked(zip.blob, zip.fileName, trackResource);
    return { kind: 'zip', fileName: zip.fileName, fileCount: zip.fileCount };
  });
}
