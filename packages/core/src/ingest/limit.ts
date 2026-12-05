import { MAX_MEDIA_FILES, MAX_PHOTO_BYTES, MAX_VIDEO_BYTES } from '../constants';
import type { ErrorCode } from '../types/errors';
import type { ExcludedItem } from '../types/plan';

/** The fields of an item that define capture order. */
export type CaptureOrdered = {
  readonly id: string;
  /** Capture instant, epoch ms UTC. */
  readonly capturedAt: number;
  readonly relativePath: string;
};

/**
 * Capture order (prd 3.1.3 "first 3000 by capture order", prd 3.6.1): `capturedAt` ascending,
 * then `relativePath`, then `id`, so equal times still sort deterministically.
 */
export function compareCaptureOrder(a: CaptureOrdered, b: CaptureOrdered): number {
  return (
    a.capturedAt - b.capturedAt ||
    (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/**
 * Ids beyond the media count limit (prd 3.1.3): the first `max` items by capture order are
 * kept, the rest are dropped (`E_TOO_MANY_FILES`, warning).
 *
 * @param max limit, default {@link MAX_MEDIA_FILES} (3000)
 */
export function overLimitIds(
  kept: ReadonlyArray<CaptureOrdered>,
  max: number = MAX_MEDIA_FILES,
): ReadonlySet<string> {
  if (kept.length <= max) return new Set();
  return new Set(
    [...kept]
      .sort(compareCaptureOrder)
      .slice(max)
      .map((i) => i.id),
  );
}

/** Result of {@link applyMediaLimit}. */
export type MediaLimitResult = {
  /** Ids that leave the ingest result entirely: over-limit items and copies of them. */
  readonly leavingIds: ReadonlySet<string>;
  /** Exclusions that stay (copies of dropped items are removed with them). */
  readonly excluded: ReadonlyArray<ExcludedItem>;
  /** Number of kept items dropped by the limit. */
  readonly droppedCount: number;
};

/**
 * Applies the count limit (prd 3.1.3) to the kept items and cascades it to exact-duplicate
 * copies: a copy whose `duplicateOf` was dropped leaves with it, so no exclusion points to an
 * item outside the result (prd 2.3 `duplicateOf` must reference an existing item).
 */
export function applyMediaLimit(
  kept: ReadonlyArray<CaptureOrdered>,
  excluded: ReadonlyArray<ExcludedItem>,
  max: number = MAX_MEDIA_FILES,
): MediaLimitResult {
  const dropped = overLimitIds(kept, max);
  const leavingIds = new Set(dropped);
  const stay: ExcludedItem[] = [];
  for (const e of excluded) {
    if ('duplicateOf' in e && dropped.has(e.duplicateOf)) leavingIds.add(e.itemId);
    else stay.push(e);
  }
  return { leavingIds, excluded: stay, droppedCount: dropped.size };
}

/** Exclusion reason of a per-item ingest error (prd 3.1.3, prd §4). */
export type ItemErrorReason = 'unsupported' | 'decode_failed';

/**
 * Maps a per-item error to its exclusion reason: `E_FILE_TOO_LARGE` → `unsupported`
 * (prd 3.1.3); anything else (`E_DECODE_FAILED`, unreadable file) → `decode_failed` (prd §4).
 */
export function excludeReasonForError(code: ErrorCode): ItemErrorReason {
  return code === 'E_FILE_TOO_LARGE' ? 'unsupported' : 'decode_failed';
}

/** Largest accepted file size of a media kind in bytes (prd 3.1.3). */
export function maxFileBytes(kind: 'photo' | 'video'): number {
  return kind === 'photo' ? MAX_PHOTO_BYTES : MAX_VIDEO_BYTES;
}
