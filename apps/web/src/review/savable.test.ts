import type { AppliedPlan } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import { hasSavableCarousels } from './savable';
import { planOf, may } from './testPlan';

function applied(
  summary: ReadonlyArray<string> | null,
  carousels: boolean,
  skipCarousels: ReadonlyArray<string> = [],
): AppliedPlan {
  const plan = planOf(
    [{ id: 'a', dateFrom: may(1), ...(carousels ? {} : { slides: null }) }],
    summary,
  );
  return { plan, skipCarousels };
}

describe('hasSavableCarousels', () => {
  // T66 note: «Сохранить все» is disabled when there is nothing to save
  it('returns true when a chapter has a carousel', () => {
    expect(hasSavableCarousels(applied(null, true))).toBe(true);
  });

  it('returns true when only the summary has a carousel', () => {
    expect(hasSavableCarousels(applied(['a-1'], false))).toBe(true);
  });

  it('returns false when the plan has no carousel', () => {
    expect(hasSavableCarousels(applied(null, false))).toBe(false);
  });

  // prd 3.22.6.8: carousels excluded from saving are not saved
  it('returns false when every carousel is excluded from saving', () => {
    expect(hasSavableCarousels(applied(['a-1'], true, ['summary', 'a']))).toBe(false);
  });

  // T64 review: a stale skip key of a chapter without a carousel does not hide a savable one
  it('returns true when a skip key belongs to a chapter without a carousel', () => {
    const plan = planOf([
      { id: 'a', dateFrom: may(1) },
      { id: 'b', dateFrom: may(2), slides: null },
    ]);

    expect(hasSavableCarousels({ plan, skipCarousels: ['b'] })).toBe(true);
  });

  it('returns false without a plan', () => {
    expect(hasSavableCarousels(null)).toBe(false);
  });
});
