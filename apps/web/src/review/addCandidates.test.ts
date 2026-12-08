import { type MediaItem, SUMMARY_KEY, type TripPlan } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import {
  type AddContext,
  alternateCandidates,
  candidatesOf,
  tripCandidates,
} from './addCandidates';

const slide = (itemId: string) => ({
  itemId,
  mode: 'crop' as const,
  crop: { x: 0, y: 0, w: 1, h: 1 },
  color: { wbGain: [1, 1, 1] as const, exposureGain: 1 },
});

const carousel = (ids: ReadonlyArray<string>) => ({
  coverOptions: [],
  coverId: ids[0] ?? '',
  slides: ids.map(slide),
});

/**
 * c1: kept a, b, c, d, s (suspect); slides a, b; alternates nd (excluded near-dup), c.
 * c2: kept e, f; slide e. c3: kept g only, no carousel. Summary: slides a, e; alternates f, b.
 */
const PLAN: AddContext['plan'] = {
  chapters: [
    {
      id: 'c1',
      title: 'Стамбул',
      place: null,
      dateFrom: 0,
      dateTo: 10,
      itemIds: ['a', 'b', 'c', 'd', 's'],
      videoIds: ['vid'],
      carousel: carousel(['a', 'b']),
      alternates: ['nd', 'c'],
    },
    {
      id: 'c2',
      title: 'Измир',
      place: null,
      dateFrom: 20,
      dateTo: 30,
      itemIds: ['e', 'f'],
      videoIds: [],
      carousel: carousel(['e']),
      alternates: ['f'],
    },
    {
      id: 'c3',
      title: 'Эфес',
      place: null,
      dateFrom: 40,
      dateTo: 40,
      itemIds: ['g'],
      videoIds: [],
      carousel: null,
      alternates: [],
    },
  ],
  summary: { title: 'Итоги', carousel: carousel(['a', 'e']), alternates: ['f', 'b'] },
  suspects: [{ itemId: 's', reason: 'document' }],
  excluded: [
    { itemId: 'x', reason: 'blurry' },
    { itemId: 'nd', reason: 'near_duplicate', duplicateOf: 'c' },
    { itemId: 'v', reason: 'dark' },
    { itemId: 'cp', reason: 'exact_duplicate', duplicateOf: 'a' },
    { itemId: 'oor', reason: 'out_of_range' },
    { itemId: 'doc', reason: 'document' },
    { itemId: 'scr', reason: 'screenshot' },
  ],
} satisfies Pick<TripPlan, 'chapters' | 'summary' | 'suspects' | 'excluded'>;

/** Capture times: `x` is the earliest excluded photo, then nd, doc, scr. */
const TIMES: Record<string, number> = {
  a: 1,
  b: 2,
  c: 3,
  d: 4,
  s: 5,
  nd: 3,
  x: 0,
  doc: 6,
  scr: 25,
};

function items(): ReadonlyMap<string, Pick<MediaItem, 'kind' | 'capturedAt'>> {
  const photos = ['a', 'b', 'c', 'd', 's', 'e', 'f', 'g', 'x', 'nd', 'cp', 'oor', 'doc', 'scr'];
  const map = new Map<string, Pick<MediaItem, 'kind' | 'capturedAt'>>(
    photos.map((id) => [id, { kind: 'photo', capturedAt: TIMES[id] ?? 10 }]),
  );
  map.set('v', { kind: 'video', capturedAt: 1 });
  map.set('vid', { kind: 'video', capturedAt: 2 });
  return map;
}

const CTX: AddContext = { plan: PLAN, items: items(), overrides: { confirmedSuspects: ['doc'] } };

const ids = (list: ReadonlyArray<{ readonly itemId: string }>) => list.map((c) => c.itemId);

describe('alternateCandidates', () => {
  it('lists the chapter alternates in their order when the tab is «Запасные»', () => {
    // prd 3.19.3: same order as the replace drawer
    expect(ids(alternateCandidates(CTX, 'c1'))).toEqual(['nd', 'c']);
  });

  it('badges an excluded near-duplicate and restores it on add', () => {
    // prd 3.19.3 same badges as the replace drawer; prd 3.19.4 how = "restore"
    const [nd, c] = alternateCandidates(CTX, 'c1');

    expect(nd).toEqual({ itemId: 'nd', how: 'restore', badge: { kind: 'nearDuplicate' } });
    expect(c).toEqual({ itemId: 'c', how: 'kept', badge: null });
  });

  it('lists the summary alternates for the summary key', () => {
    // prd 3.19.3: summary alternates (prd 3.7b.9)
    expect(ids(alternateCandidates(CTX, SUMMARY_KEY))).toEqual(['f', 'b']);
  });

  it('is empty when the chapter has no carousel', () => {
    expect(alternateCandidates(CTX, 'c3')).toEqual([]);
  });
});

describe('tripCandidates', () => {
  it('groups the photos by chapter in plan order and then the excluded group', () => {
    // prd 3.19.3: chapter groups (title header) in plan order, then «Исключённые»
    const groups = tripCandidates(CTX, 'c1');

    expect(groups.map((g) => (g.kind === 'chapter' ? g.title : 'excluded'))).toEqual([
      'Стамбул',
      'Измир',
      'Эфес',
      'excluded',
    ]);
  });

  it('leaves out the current slides of the carousel and keeps chronological order', () => {
    // prd 3.19.3: every photo that is not a slide of this carousel, chronological in a group
    const [own, other] = tripCandidates(CTX, 'c1');

    expect(ids(own?.candidates ?? [])).toEqual(['c', 'd', 's']);
    expect(ids(other?.candidates ?? [])).toEqual(['e', 'f']);
  });

  it('badges an uncleared suspect in its chapter and clears it on add', () => {
    // prd 3.19.3 «Возможно, документ»; prd 3.19.4 how = "clearSuspect"
    const own = tripCandidates(CTX, 'c1')[0];

    expect(own?.candidates.find((c) => c.itemId === 's')).toEqual({
      itemId: 's',
      how: 'clearSuspect',
      badge: { kind: 'suspect' },
    });
  });

  it('lists only restorable excluded photos in capture order with the reason badge', () => {
    // prd 3.19.3: restorable reasons only (prd 2.3); videos and exact_duplicate / out_of_range not listed
    const excluded = tripCandidates(CTX, 'c1').at(-1);

    expect(excluded?.kind).toBe('excluded');
    expect(excluded?.candidates).toEqual([
      { itemId: 'x', how: 'restore', badge: { kind: 'excluded', reason: 'blurry' } },
      { itemId: 'nd', how: 'restore', badge: { kind: 'excluded', reason: 'near_duplicate' } },
      { itemId: 'doc', how: 'clearSuspect', badge: { kind: 'excluded', reason: 'document' } },
      { itemId: 'scr', how: 'restore', badge: { kind: 'excluded', reason: 'screenshot' } },
    ]);
  });

  it('restores a document exclusion when it is not a confirmed suspect', () => {
    // mirrors restoreOverrides (prd 3.11.3): only a confirmed suspect is cleared
    const ctx: AddContext = { ...CTX, overrides: { confirmedSuspects: [] } };

    const doc = tripCandidates(ctx, 'c1')
      .at(-1)
      ?.candidates.find((c) => c.itemId === 'doc');

    expect(doc?.how).toBe('restore');
  });

  it('omits a chapter whose photos are all slides of the carousel', () => {
    const ctx: AddContext = {
      ...CTX,
      plan: {
        ...PLAN,
        summary: { title: 'Итоги', carousel: carousel(['e', 'f']), alternates: [] },
      },
    };

    const titles = tripCandidates(ctx, SUMMARY_KEY).map((g) => (g.kind === 'chapter' ? g.id : ''));

    expect(titles).not.toContain('c2');
  });

  it('is empty when the chapter has no carousel', () => {
    expect(tripCandidates(CTX, 'c3')).toEqual([]);
  });
});

describe('candidatesOf', () => {
  it('flattens the groups of «Все фото поездки» in display order', () => {
    // prd 3.11.5: the preview browses the same list
    expect(ids(candidatesOf(CTX, 'c2', 'all'))).toEqual([
      'a',
      'b',
      'c',
      'd',
      's',
      'f',
      'g',
      'x',
      'nd',
      'doc',
      'scr',
    ]);
  });

  it('returns the alternates for the «Запасные» tab', () => {
    expect(ids(candidatesOf(CTX, 'c2', 'alternates'))).toEqual(['f']);
  });
});
