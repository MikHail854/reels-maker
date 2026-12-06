import {
  EMPTY_PLAN_OVERRIDES,
  EXCLUDE_REASONS,
  type ExcludedItem,
  type MediaItem,
  type PlanOverrides,
  planOverridesSchema,
} from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import { t } from '../app/i18n/ru';
import { groupExcluded, isRestorable, openableIds, reasonKey, restoreOverrides } from './groups';

function overrides(patch: Partial<PlanOverrides> = {}): PlanOverrides {
  return { ...EMPTY_PLAN_OVERRIDES, ...patch };
}

describe('isRestorable', () => {
  it('allows restoring the reasons computed by core', () => {
    // prd 3.11.3
    const reasons = ['near_duplicate', 'screenshot', 'blurry', 'dark', 'accidental', 'document'];

    expect(reasons.every((r) => isRestorable(r as ExcludedItem['reason']))).toBe(true);
  });

  it('refuses ingest exclusions', () => {
    // prd 3.11.3: exact_duplicate, out_of_range, unsupported, decode_failed are not restorable
    const reasons = ['exact_duplicate', 'out_of_range', 'unsupported', 'decode_failed'] as const;

    expect(reasons.some((r) => isRestorable(r))).toBe(false);
  });
});

describe('groupExcluded', () => {
  it('groups by reason in display order and keeps plan order inside a group', () => {
    // prd 3.11.3
    const excluded: ExcludedItem[] = [
      { itemId: 'o1', reason: 'out_of_range' },
      { itemId: 'b1', reason: 'blurry' },
      { itemId: 'n1', reason: 'near_duplicate', duplicateOf: 'w' },
      { itemId: 'b2', reason: 'blurry' },
    ];

    const groups = groupExcluded(excluded);

    expect(groups.map((g) => [g.reason, g.restorable, g.items.map((i) => i.itemId)])).toEqual([
      ['near_duplicate', true, ['n1']],
      ['blurry', true, ['b1', 'b2']],
      ['out_of_range', false, ['o1']],
    ]);
  });

  it('returns no groups when nothing is excluded', () => {
    expect(groupExcluded([])).toEqual([]);
  });

  it('covers every exclusion reason with a Russian label', () => {
    const groups = groupExcluded(
      EXCLUDE_REASONS.map((reason, i): ExcludedItem =>
        reason === 'near_duplicate' || reason === 'exact_duplicate'
          ? { itemId: `i${String(i)}`, reason, duplicateOf: 'w' }
          : { itemId: `i${String(i)}`, reason },
      ),
    );

    expect(groups).toHaveLength(EXCLUDE_REASONS.length);
    expect(groups.every((g) => t(reasonKey(g.reason)).trim() !== '')).toBe(true);
  });
});

describe('restoreOverrides', () => {
  it('adds a restorable item to restored', () => {
    // prd 3.11.3: restore writes overrides.restored
    const result = restoreOverrides(overrides({ restored: ['x'] }), {
      itemId: 'n1',
      reason: 'near_duplicate',
      duplicateOf: 'w',
    });

    expect(result.restored).toEqual(['x', 'n1']);
  });

  it('makes a confirmed document a regular kept photo when it is restored', () => {
    // prd 3.11.3: a restored item becomes a regular kept photo of its chapter (not a suspect again)
    const result = restoreOverrides(
      overrides({ confirmedSuspects: ['d1', 'd2'], clearedSuspects: ['c1'] }),
      { itemId: 'd1', reason: 'document' },
    );

    expect(result.confirmedSuspects).toEqual(['d2']);
    expect(result.clearedSuspects).toEqual(['c1', 'd1']);
    expect(result.restored).toEqual([]);
    expect(planOverridesSchema.safeParse(result).success).toBe(true);
  });

  it('leaves overrides unchanged when the reason is not restorable', () => {
    const current = overrides();

    const result = restoreOverrides(current, { itemId: 'u', reason: 'unsupported' });

    expect(result).toBe(current);
  });

  it('does not duplicate an id that is already restored', () => {
    const current = overrides({ restored: ['b1'] });

    const result = restoreOverrides(current, { itemId: 'b1', reason: 'blurry' });

    expect(result).toBe(current);
  });
});

describe('openableIds', () => {
  const items = new Map<string, MediaItem>(
    [
      ['p1', 'photo'],
      ['v1', 'video'],
      ['p2', 'photo'],
    ].map(([id, kind]) => [id as string, { id, kind } as unknown as MediaItem]),
  );

  it('lists the photos of an openable group in group order', () => {
    // prd 3.11.5: the preview browses the neighbours of the same list
    const [group] = groupExcluded([
      { itemId: 'p2', reason: 'blurry' },
      { itemId: 'v1', reason: 'blurry' },
      { itemId: 'p1', reason: 'blurry' },
    ]);

    expect(group && openableIds(group, items)).toEqual(['p2', 'p1']);
  });

  it('opens nothing when the reason has no readable image', () => {
    // prd 3.11.3: unsupported / decode_failed / out_of_range are never shown as images
    const groups = groupExcluded([
      { itemId: 'p1', reason: 'unsupported' },
      { itemId: 'p2', reason: 'decode_failed' },
      { itemId: 'p1', reason: 'out_of_range' },
    ]);

    expect(groups.map((g) => openableIds(g, items))).toEqual([[], [], []]);
  });
});
