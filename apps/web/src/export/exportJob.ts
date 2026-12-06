/**
 * One export run of the app (prd 2.4, prd 3.12): builds the sources and the HEIC-capable decoder
 * from the session, calls export-web for the chosen target behind the app error boundary
 * (`runExport`) and always releases the decoder (also on cancel/error, prd 3.13). Source files
 * are only read (prd 3.12.5).
 */
import type { AppliedPlan } from '@trip-pack/core';
import {
  type ExportProgress,
  exportSourcesFrom,
  exportTripToDirectory,
  exportTripToZip,
} from '@trip-pack/export-web';

import { createExportDecoder, runExport } from '../pipeline/exportWiring';
import type { TripSession } from '../pipeline/session';
import { downloadBlob } from './download';
import { heicNativeOnce } from './heicNative';
import { LUT_URLS } from './lutUrls';

/** Where to write: a ZIP download, or a directory picked by the user (`pickExportDirectory`). */
export type ExportDestination =
  | { readonly kind: 'zip' }
  | {
      readonly kind: 'directory';
      readonly directory: FileSystemDirectoryHandle;
      /** Sorted originals (prd 3.12.2); null = carousels only. */
      readonly originals: { readonly includeVideos: boolean } | null;
    };

/** Inputs of {@link runExportJob}. */
export type ExportJobInput = {
  readonly session: Pick<TripSession, 'items' | 'ingest'>;
  /** Effective plan + `skipCarousels` (prd 2.3). */
  readonly applied: AppliedPlan;
  readonly tripName: string;
  readonly destination: ExportDestination;
  readonly signal: AbortSignal;
  readonly onProgress: (progress: ExportProgress) => void;
  /** Registers a cleanup with the app (store `trackResource`); returns its unregister. */
  readonly trackResource: (dispose: () => void) => () => void;
};

/** Outcome of a finished export. */
export type ExportJobResult =
  | { readonly kind: 'zip'; readonly fileName: string; readonly fileCount: number }
  | { readonly kind: 'directory'; readonly folderName: string; readonly fileCount: number };

/**
 * Runs the export and, for a ZIP, starts its download (object URL revoked afterwards).
 *
 * @throws AppError `E_CANCELLED` (signal; directory: `details.folderName` once the trip folder
 *   exists — partially written files stay, prd 3.12.3), `E_EXPORT_FAILED` (`details.reason`,
 *   prd 3.12.4), `E_OUT_OF_MEMORY`, `E_INTERNAL` (logged once with an error id)
 */
export async function runExportJob(input: ExportJobInput): Promise<ExportJobResult> {
  const { session, applied, destination, signal } = input;
  return runExport(async () => {
    const heicNative = await heicNativeOnce();
    const sources = exportSourcesFrom(session.items, session.ingest.files);
    const decoder = createExportDecoder(sources, session.items, heicNative);
    const untrack = input.trackResource(decoder.dispose);
    const common = {
      plan: applied.plan,
      sources,
      tripName: input.tripName,
      skipCarousels: new Set(applied.skipCarousels),
      decodeSource: decoder.decodeSource,
      lutUrls: LUT_URLS,
      signal,
      onProgress: input.onProgress,
    };
    try {
      if (destination.kind === 'zip') {
        const zip = await exportTripToZip(common);
        let untrackDownload: (() => void) | null = null;
        const revoke = downloadBlob(zip.blob, zip.fileName, {
          // a fired revoke leaves nothing to release on reset
          onRevoked: () => {
            untrackDownload?.();
          },
        });
        untrackDownload = input.trackResource(revoke);
        return { kind: 'zip', fileName: zip.fileName, fileCount: zip.fileCount };
      }
      const result = await exportTripToDirectory({
        ...common,
        directory: destination.directory,
        originals: destination.originals,
      });
      return { kind: 'directory', folderName: result.folderName, fileCount: result.fileCount };
    } finally {
      untrack();
      decoder.dispose();
    }
  });
}
