/**
 * App-side wiring of the save (T15 notes, prd 3.22.7): the HEIC-capable slide decoder of
 * media-web, the carousels to save in publication order and the error boundary that logs an
 * unexpected save `E_INTERNAL` once with an error id (export-web does not log). The default
 * `<TripName>` is `review/tripName.ts` (prd 3.22.7.4).
 */
import {
  AppError,
  chapterStartWallResolver,
  isAppError,
  type MediaItem,
  type TripPlan,
} from '@trip-pack/core';
import {
  type CarouselJob,
  createBrowserDecodeSource,
  type DecodeSource,
  type ExportSources,
  listCarousels,
} from '@trip-pack/export-web';
import { createHeicDecoder, exportClip, type HeicDecoder } from '@trip-pack/media-web';

import { selectedClip } from '../review/carousel';
import { reportRunError } from './errors';
import type { TripSession } from './session';

/** A slide decoder for the export plus its cleanup (terminates the HEIC workers). */
export type ExportDecoder = {
  readonly decodeSource: DecodeSource;
  /** Terminates the HEIC decoder workers; call when the export ends (also on cancel/error). */
  readonly dispose: () => void;
};

/**
 * Slide source decoder for export (T15 note): HEIC originals through the media-web decoder
 * (native / WebCodecs / libheif, prd 3.2.4) at the required size, everything else through the
 * browser (`createBrowserDecodeSource`, EXIF orientation applied once). Export bounds the
 * concurrency itself.
 */
export function createExportDecoder(
  sources: ExportSources,
  items: ReadonlyArray<MediaItem>,
  heicNative: boolean,
): ExportDecoder {
  const browser = createBrowserDecodeSource(sources);
  const heicIds = new Set(
    items.filter((i) => i.kind === 'photo' && i.format === 'heic').map((i) => i.id),
  );
  let heic: HeicDecoder | null = null;
  const decodeSource: DecodeSource = async (itemId, targetPx, signal) => {
    const source = sources.get(itemId);
    if (!heicIds.has(itemId) || source === undefined) return browser(itemId, targetPx, signal);
    heic ??= createHeicDecoder({ heicNative });
    const longSidePx = Math.max(targetPx.widthPx, targetPx.heightPx);
    try {
      const decoded = await heic.decode(source.file, longSidePx, { signal, quality: 'high' });
      return decoded.bitmap;
    } catch (error) {
      if (isAppError(error) && error.code === 'E_DECODE_FAILED') {
        throw new AppError('E_DECODE_FAILED', error.message, {
          cause: error,
          details: { ...error.details, itemId },
        });
      }
      throw error;
    }
  };
  return {
    decodeSource,
    dispose: () => {
      heic?.dispose();
      heic = null;
    },
  };
}

/**
 * Carousels to save in publication order (prd 3.22.6.6, prd 3.22.7.3): folders `<NN title>` from
 * core `publicationOrder` with the session's overrides (`carouselOrder`, `excludedFromExport`,
 * `title`) and each chapter's local start (its start item's offset, else the browser zone).
 * Excluded-from-save carousels are left out.
 */
export function saveCarouselJobs(
  session: Pick<TripSession, 'items' | 'offsetResolver' | 'overrides'> &
    Partial<Pick<TripSession, 'ingest'>>,
  plan: TripPlan,
): CarouselJob[] {
  const startWall = chapterStartWallResolver(
    new Map(session.items.map((i) => [i.id, i])),
    session.offsetResolver,
  );
  const jobs = listCarousels(plan, session.overrides, startWall);
  const files = session.ingest?.files;
  if (!files) return jobs;
  const clips = session.items.flatMap(({ id, kind }) => {
    const file = kind === 'video' && files.get(id);
    const range = file && selectedClip(file);
    if (!file || !range || !range.target) return [];
    return [{ id, file, range, after: range.after ?? 0 }];
  });
  clips.sort((a, b) => a.after - b.after);
  return jobs.map((job) => {
    const slides = [...job.slides];
    let inserted = 0;
    for (const { id, file, range, after } of clips) {
      if (range.target !== job.key) continue;
      slides.splice(after + inserted++, 0, {
        itemId: id,
        encodeClip: (signal) => exportClip(file, range.start, range.end, signal),
      });
    }
    return { ...job, slides };
  });
}

/**
 * Runs an export call behind the app error boundary: an unexpected `E_INTERNAL` gets an error id
 * and is logged once (T15 note); `E_CANCELLED` / `E_EXPORT_FAILED` pass through unchanged.
 */
export async function runExport<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw reportRunError(error, 'export');
  }
}
