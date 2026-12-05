/**
 * Sorted originals (prd 2.4, prd 3.12.2): the unchanged original files of kept items, by chapter,
 * `originals/NN_<title>/<fileName>`. Files are streamed by the writer, never re-encoded or read
 * whole; excluded items are not part of any chapter and are therefore never copied.
 */
import { AppError, type TripPlan } from '@trip-pack/core';

import { ORIGINALS_FOLDER } from './constants';
import type { ExportEntry } from './entries';
import { chapterFolderName, numberWidth, sanitizeFileName, uniqueName } from './naming';
import type { ExportSources } from './sources';

/** Options of {@link listOriginals}. */
export type OriginalsOptions = {
  /** Copy the kept videos too (prd 2.4: toggle, default on). */
  readonly includeVideos?: boolean;
};

/**
 * Output entries of the sorted originals: for every chapter (NN = 1-based plan position, the same
 * as its carousel folder) its kept photos, then (when `includeVideos`) its kept videos. Name
 * collisions inside a chapter folder (case-insensitive, after sanitizing) get ` (2)`, ` (3)`…
 * before the extension (prd 2.4).
 *
 * @throws AppError `E_INTERNAL` when an item has no source in `sources` (inconsistent input)
 */
export function listOriginals(
  plan: TripPlan,
  sources: ExportSources,
  options: OriginalsOptions = {},
): ExportEntry[] {
  const includeVideos = options.includeVideos ?? true; // prd 2.4: default on
  const width = numberWidth(plan.chapters.length);
  return plan.chapters.flatMap((chapter, i) => {
    const folder = chapterFolderName(i + 1, chapter.title, width);
    const ids = includeVideos ? [...chapter.itemIds, ...chapter.videoIds] : chapter.itemIds;
    const taken = new Set<string>();
    return ids.map((itemId): ExportEntry => {
      const source = sources.get(itemId);
      if (source === undefined) {
        throw new AppError('E_INTERNAL', 'Export source missing', { details: { itemId } });
      }
      const name = uniqueName(sanitizeFileName(source.file.name), taken, 'file');
      return { path: [ORIGINALS_FOLDER, folder, name], data: source.file };
    });
  });
}
