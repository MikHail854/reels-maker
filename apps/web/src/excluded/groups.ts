/**
 * "Excluded" bin logic (prd 3.11.3): grouping of `plan.excluded` by reason, which reasons the user
 * may restore, and the overrides edit of a restore. Pure — the screen only renders the result.
 */
import type { ExcludedItem, ExcludeReason, MediaItem, PlanOverrides } from '@trip-pack/core';

import type { MessageKey } from '../app/i18n/ru';

/**
 * Reasons computed by core that a restore undoes (prd 2.3 application rules, prd 3.11.3);
 * `document` is a confirmed suspect (prd 3.11.6). Mirrors core `buildPlan` RESTORABLE.
 */
export const RESTORABLE_REASONS: ReadonlySet<ExcludeReason> = new Set([
  'near_duplicate',
  'screenshot',
  'blurry',
  'dark',
  'accidental',
  'document',
]);

/**
 * Display order of the bin: restorable groups first (most useful to review), then the read-only
 * ingest exclusions (prd 3.11.3: `exact_duplicate`, `unsupported`, `decode_failed`, `out_of_range`).
 */
export const EXCLUDED_GROUP_ORDER: ReadonlyArray<ExcludeReason> = [
  'near_duplicate',
  'blurry',
  'dark',
  'accidental',
  'screenshot',
  'document',
  'exact_duplicate',
  'unsupported',
  'decode_failed',
  'out_of_range',
];

/** One group of the bin: every excluded item with `reason`, in plan order. */
export type ExcludedGroup = {
  readonly reason: ExcludeReason;
  readonly restorable: boolean;
  readonly items: ReadonlyArray<ExcludedItem>;
};

/** Whether an item excluded for `reason` can be restored (prd 3.11.3). */
export function isRestorable(reason: ExcludeReason): boolean {
  return RESTORABLE_REASONS.has(reason);
}

/** Groups `excluded` by reason in {@link EXCLUDED_GROUP_ORDER}; empty groups are omitted. */
export function groupExcluded(excluded: ReadonlyArray<ExcludedItem>): ExcludedGroup[] {
  const byReason = new Map<ExcludeReason, ExcludedItem[]>();
  for (const entry of excluded) {
    const list = byReason.get(entry.reason);
    if (list === undefined) byReason.set(entry.reason, [entry]);
    else list.push(entry);
  }
  return EXCLUDED_GROUP_ORDER.flatMap((reason) => {
    const items = byReason.get(reason);
    return items === undefined ? [] : [{ reason, restorable: isRestorable(reason), items }];
  });
}

/**
 * Overrides after restoring `entry` (prd 3.11.3): a confirmed suspect (`document`) becomes a regular
 * kept photo of its chapter (moved from `confirmedSuspects` to `clearedSuspects`, so it is neither
 * excluded nor shown as a suspect again — prd 3.11.3, 3.11.6); any other restorable
 * reason adds the id to `restored`. Non-restorable reasons and already restored ids leave
 * `overrides` unchanged (same object).
 */
export function restoreOverrides(overrides: PlanOverrides, entry: ExcludedItem): PlanOverrides {
  if (!isRestorable(entry.reason)) return overrides;
  const id = entry.itemId;
  if (entry.reason === 'document' && overrides.confirmedSuspects.includes(id)) {
    return {
      ...overrides,
      confirmedSuspects: overrides.confirmedSuspects.filter((x) => x !== id),
      clearedSuspects: overrides.clearedSuspects.includes(id)
        ? overrides.clearedSuspects
        : [...overrides.clearedSuspects, id],
    };
  }
  if (overrides.restored.includes(id)) return overrides;
  return { ...overrides, restored: [...overrides.restored, id] };
}

/** Ingest reasons whose files cannot be shown (unreadable, or never analysed — prd 3.11.3). */
const UNOPENABLE_REASONS: ReadonlySet<ExcludeReason> = new Set([
  'unsupported',
  'decode_failed',
  'out_of_range',
]);

/** Whether items excluded for `reason` can be opened in the full-screen preview (prd 3.11.5). */
export function isOpenable(reason: ExcludeReason): boolean {
  return !UNOPENABLE_REASONS.has(reason);
}

/**
 * Ids of `group` the full-screen preview browses (prd 3.11.5: neighbours of the same list): none
 * for unopenable reasons; only photos (videos have no photo preview in MVP-1), in group order.
 */
export function openableIds(group: ExcludedGroup, items: ReadonlyMap<string, MediaItem>): string[] {
  if (!isOpenable(group.reason)) return [];
  return group.items.map((e) => e.itemId).filter((id) => items.get(id)?.kind === 'photo');
}

/** Dictionary key of a reason label (every reason has one — checked by the compiler). */
export function reasonKey(reason: ExcludeReason): MessageKey {
  return `excluded.reason.${reason}`;
}
