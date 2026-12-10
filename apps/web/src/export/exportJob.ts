/**
 * One save-all run of the app (prd 3.22.7.2–3.22.7.3, prd 3.22.7.5): builds the sources and the
 * HEIC-capable decoder from the session, calls export-web for the chosen target behind the app
 * error boundary (`runExport`) and always releases the decoder's workers after each run (also on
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

/** Starts the download of `part`; its object URL is revoked by the timer or on reset (prd 3.13). */
function downloadPart(part: ZipPartResult, trackResource: ExportJobInput['trackResource']): void {
  let untrackDownload: (() => void) | null = null;
  const revoke = downloadBlob(part.blob, part.fileName, {
    // a fired revoke leaves nothing to release on reset
    onRevoked: () => {
      untrackDownload?.();
    },
  });
  untrackDownload = trackResource(revoke);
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

/**
 * Runs the save and, for a ZIP, builds part 1 and starts its download (object URL revoked
 * afterwards); the following parts are built by the result's `nextPart` (prd 3.22.7.5).
 *
 * @throws AppError `E_CANCELLED` (signal; directory: `details.folderName` once the trip folder
 *   exists — partially written files stay, prd 3.12.3), `E_EXPORT_FAILED` (`details.reason`,
 *   prd 3.12.4), `E_OUT_OF_MEMORY`, `E_INTERNAL` (logged once with an error id)
 */
export function runExportJob(input: ExportJobInput): Promise<ExportJobResult> {
  const { session, applied, destination, signal } = input;
  return runExport(async () => {
    const heicNative = await heicNativeOnce();
    const sources = exportSourcesFrom(session.items, session.ingest.files);
    const decoder = createExportDecoder(sources, session.items, heicNative);
    const common = {
      carousels: input.carousels,
      look: applied.plan.look,
      sources,
      tripName: input.tripName,
      decodeSource: decoder.decodeSource,
      lutUrls: LUT_URLS,
      signal,
      onProgress: input.onProgress,
    };
    return withDecoder(decoder, input.trackResource, async (): Promise<ExportJobResult> => {
      if (destination.kind === 'zip') {
        const step = await startZipExport(common);
        return zipStepResult(step, 0, decoder, input.trackResource);
      }
      const result = await exportTripToDirectory({ ...common, directory: destination.directory });
      return { kind: 'directory', folderName: result.folderName, fileCount: result.fileCount };
    });
  });
}
