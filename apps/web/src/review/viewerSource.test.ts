import { SUMMARY_KEY, type TripPlan } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import { listOf } from './viewerSource';

const slide = (itemId: string) => ({
  itemId,
  mode: 'crop' as const,
  crop: { x: 0, y: 0, w: 1, h: 1 },
  color: { wbGain: [1, 1, 1] as const, exposureGain: 1 },
});

const PLAN: Pick<TripPlan, 'chapters' | 'summary' | 'suspects'> = {
  chapters: [
    {
      id: 'c1',
      title: 'c1',
      place: null,
      dateFrom: 0,
      dateTo: 0,
      itemIds: ['a', 'b', 'c', 's'],
      videoIds: [],
      carousel: { coverOptions: [], coverId: 'b', slides: [slide('b'), slide('a')] },
      alternates: ['c'],
    },
  ],
  summary: {
    title: 'Итоги',
    carousel: { coverOptions: [], coverId: 'a', slides: [slide('a')] },
    alternates: ['b'],
  },
  suspects: [{ itemId: 's', reason: 'document' }],
};

describe('listOf', () => {
  it('lists the slides in carousel order', () => {
    // prd 3.11.5: neighbours of the same list
    expect(listOf(PLAN, { kind: 'slides', key: 'c1' })).toEqual(['b', 'a']);
  });

  it('lists the summary alternates for the summary key', () => {
    expect(listOf(PLAN, { kind: 'alternates', key: SUMMARY_KEY, from: 'a' })).toEqual(['b']);
  });

  it('lists the chapter suspects', () => {
    expect(listOf(PLAN, { kind: 'suspects', key: 'c1' })).toEqual(['s']);
  });

  it('is empty when the chapter no longer exists', () => {
    expect(listOf(PLAN, { kind: 'photos', key: 'gone' })).toEqual([]);
  });
});
