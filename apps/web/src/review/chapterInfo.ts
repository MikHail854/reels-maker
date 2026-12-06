/**
 * Pure read-side helpers of the review screen (prd 3.11.1, 3.11.6): chapter dates on local wall
 * time, excluded counts per chapter, suspects per chapter, visible undated items, near-duplicate
 * alternates.
 */
import {
  type CaptureTime,
  type Chapter,
  formatRuDateRange,
  type OffsetResolver,
  spanWallRange,
  toLocalWallMs,
  type TripPlan,
} from '@trip-pack/core';

/**
 * Chapter dates as shown in the title format (`"12–14 мая"`, prd 3.6.4), on each item's local wall
 * time (prd 3.6.1); null when no item time is known.
 */
export function chapterDates(
  chapter: Pick<Chapter, 'itemIds' | 'videoIds'>,
  items: ReadonlyMap<string, CaptureTime>,
  offsetResolver: OffsetResolver,
): string | null {
  const walls = [...chapter.itemIds, ...chapter.videoIds].flatMap((id) => {
    const item = items.get(id);
    if (item === undefined) return [];
    const wallMs = toLocalWallMs(item, offsetResolver);
    return [{ fromWallMs: wallMs, toWallMs: wallMs }];
  });
  const range = spanWallRange(walls);
  return range === null ? null : formatRuDateRange(range.fromWallMs, range.toWallMs);
}

/** Follows `duplicateOf` links to a kept item (exact/near duplicates, prd 3.1.4, 3.4.4). */
function duplicateOwner(
  itemId: string,
  duplicateOf: ReadonlyMap<string, string>,
  owner: ReadonlyMap<string, string>,
): string | undefined {
  let current: string | undefined = itemId;
  const seen = new Set<string>();
  while (current !== undefined && !seen.has(current)) {
    const chapter = owner.get(current);
    if (chapter !== undefined) return chapter;
    seen.add(current);
    current = duplicateOf.get(current);
  }
  return undefined;
}

/**
 * Excluded items per chapter id (prd 3.11.1 counts): a duplicate counts for the chapter of the
 * item it duplicates; any other excluded item for the chapter whose time span contains its capture
 * instant. Items that match no chapter (e.g. out of the date range) are not counted.
 */
export function excludedCounts(
  plan: Pick<TripPlan, 'chapters' | 'excluded'>,
  items: ReadonlyMap<string, Pick<CaptureTime, 'capturedAt'>>,
): ReadonlyMap<string, number> {
  const owner = new Map<string, string>();
  for (const c of plan.chapters) {
    for (const id of [...c.itemIds, ...c.videoIds]) owner.set(id, c.id);
  }
  const duplicateOf = new Map<string, string>();
  for (const e of plan.excluded) {
    if ('duplicateOf' in e) duplicateOf.set(e.itemId, e.duplicateOf);
  }
  const counts = new Map<string, number>(plan.chapters.map((c) => [c.id, 0]));
  for (const e of plan.excluded) {
    let chapterId = duplicateOwner(e.itemId, duplicateOf, owner);
    if (chapterId === undefined) {
      const at = items.get(e.itemId)?.capturedAt;
      chapterId =
        at === undefined
          ? undefined
          : plan.chapters.find((c) => at >= c.dateFrom && at <= c.dateTo)?.id;
    }
    if (chapterId !== undefined) counts.set(chapterId, (counts.get(chapterId) ?? 0) + 1);
  }
  return counts;
}

/** Suspect photos of a chapter (prd 3.3.6, 3.11.6), in chapter order. */
export function chapterSuspects(
  chapter: Pick<Chapter, 'itemIds'>,
  plan: Pick<TripPlan, 'suspects'>,
): string[] {
  const suspects = new Set(plan.suspects.map((s) => s.itemId));
  return chapter.itemIds.filter((id) => suspects.has(id));
}

/** Undated items still in the plan (T19 note: `undated` may list items excluded later). */
export function visibleUndated(plan: Pick<TripPlan, 'undated' | 'excluded'>): string[] {
  const excluded = new Set(plan.excluded.map((e) => e.itemId));
  return plan.undated.filter((id) => !excluded.has(id));
}

/**
 * Excluded near-duplicates (prd 3.7.5): choosing one as a replacement must also restore it
 * (prd 2.3).
 */
export function nearDuplicateIds(plan: Pick<TripPlan, 'excluded'>): ReadonlySet<string> {
  return new Set(plan.excluded.filter((e) => e.reason === 'near_duplicate').map((e) => e.itemId));
}
