/**
 * Trip date range on local wall time (prd 2.4 `Trip_<dateFrom>_<dateTo>`, prd 3.7b.8): the export
 * name and the summary title must use the capture place's calendar, not the browser zone.
 */
import { type CaptureTime, type OffsetResolver, toLocalWallMs } from '../time/localWall';
import type { TripPlan } from '../types/plan';

/** Inclusive range of local wall times written as UTC ms (see `toLocalWallMs`). */
export type WallRange = {
  readonly fromWallMs: number;
  readonly toWallMs: number;
};

/**
 * Smallest range covering every given range (min of starts, max of ends); `null` when empty.
 * With mixed time zones wall time is not monotone in capture order, so this is a min/max.
 */
export function spanWallRange(ranges: ReadonlyArray<WallRange>): WallRange | null {
  if (ranges.length === 0) return null;
  let fromWallMs = Number.POSITIVE_INFINITY;
  let toWallMs = Number.NEGATIVE_INFINITY;
  for (const r of ranges) {
    fromWallMs = Math.min(fromWallMs, r.fromWallMs, r.toWallMs);
    toWallMs = Math.max(toWallMs, r.fromWallMs, r.toWallMs);
  }
  return { fromWallMs, toWallMs };
}

/**
 * Local wall-time range of the trip (prd 2.4): over every kept item of the plan's chapters
 * (`itemIds` and `videoIds`), each at its own local wall time (item `tzOffsetMin`, else
 * `fallbackOffsetMin`, as for chapters, prd 3.6.1). Ids missing from `items` are skipped.
 *
 * @param items capture times by item id (a `Map` of `MediaItem`s fits)
 * @param fallbackOffsetMin minutes east of UTC, or a resolver of the browser offset
 * @returns `null` when the plan has no chapter item with a known capture time
 */
export function tripDateRange(
  plan: Pick<TripPlan, 'chapters'>,
  items: ReadonlyMap<string, CaptureTime>,
  fallbackOffsetMin: number | OffsetResolver,
): WallRange | null {
  const ranges: WallRange[] = [];
  for (const chapter of plan.chapters) {
    for (const id of [...chapter.itemIds, ...chapter.videoIds]) {
      const item = items.get(id);
      if (item === undefined) continue;
      const wallMs = toLocalWallMs(item, fallbackOffsetMin);
      ranges.push({ fromWallMs: wallMs, toWallMs: wallMs });
    }
  }
  return spanWallRange(ranges);
}

/** `YYYY-MM-DD` of a local wall time (prd 2.4 trip name dates); no time zone conversion. */
export function formatWallDate(wallMs: number): string {
  const date = new Date(wallMs);
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
