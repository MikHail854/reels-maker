import {
  applyOverrides,
  EMPTY_PLAN_OVERRIDES,
  type PhotoItem,
  type PlanOverrides,
  type Slide,
  SUMMARY_KEY,
  type TripPlan,
} from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import {
  clearSuspect,
  confirmSuspects,
  moveSlide,
  removeSlide,
  replaceSlide,
  setCover,
  setExcludedFromExport,
  setSlideMode,
  setTitle,
} from './edits';

const KEY = 'chapter:a';

function photo(id: string, i: number): PhotoItem {
  return {
    id,
    kind: 'photo',
    format: 'jpeg',
    fileName: `${id}.jpg`,
    relativePath: `${id}.jpg`,
    sizeBytes: 1000,
    width: 800,
    height: 1000,
    capturedAt: 1_700_000_000_000 + i * 60_000,
    capturedAtSource: 'exif',
    tzOffsetMin: 0,
    gps: null,
    device: null,
    features: null,
  };
}

const ITEMS = ['a', 'b', 'c', 'd', 'e'].map(photo);

function slide(itemId: string): Slide {
  return {
    itemId,
    mode: 'crop',
    crop: { x: 0, y: 0, w: 1, h: 1 },
    color: { wbGain: [1, 1, 1], exposureGain: 1 },
  };
}

/** One chapter: kept a–e, generated carousel a, b, c; alternates d, e. */
const PLAN: TripPlan = {
  version: 1,
  seed: 1,
  look: 'natural',
  carouselSize: 3,
  chapters: [
    {
      id: KEY,
      title: 'Рим, 14 ноября',
      place: null,
      dateFrom: ITEMS[0]?.capturedAt ?? 0,
      dateTo: ITEMS[4]?.capturedAt ?? 0,
      itemIds: ['a', 'b', 'c', 'd', 'e'],
      videoIds: [],
      carousel: { coverOptions: [], coverId: 'a', slides: ['a', 'b', 'c'].map(slide) },
      alternates: ['d', 'e'],
    },
  ],
  summary: null,
  excluded: [],
  undated: [],
  suspects: [],
};

/** Effective slide ids after applying `o` (core applier, prd 2.3). */
function slidesOf(o: PlanOverrides): string[] {
  const { plan } = applyOverrides(PLAN, o, ITEMS);
  return plan.chapters[0]?.carousel?.slides.map((s) => s.itemId) ?? [];
}

const ORDER = ['a', 'b', 'c'];

describe('moveSlide', () => {
  it('moves a slide one step right when the right button is used', () => {
    // prd 3.11.2 reorder
    const o = moveSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 1, 2);

    expect(slidesOf(o)).toEqual(['a', 'c', 'b']);
  });

  it('makes the moved slide the cover when it lands at index 0', () => {
    // prd 2.3: slides[0] is the cover
    const o = moveSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 2, 0);

    expect(slidesOf(o)).toEqual(['c', 'a', 'b']);
    expect(o.carousels[KEY]?.coverId).toBe('c');
  });

  it('returns the same overrides when the move is out of range', () => {
    const o = moveSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 2, 3);

    expect(o).toBe(EMPTY_PLAN_OVERRIDES);
  });
});

describe('setCover', () => {
  it('moves the chosen slide to the front and keeps the others in order', () => {
    // prd 3.11.2 set cover
    const o = setCover(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'b');

    expect(slidesOf(o)).toEqual(['b', 'a', 'c']);
  });
});

describe('removeSlide', () => {
  it('drops the slide when it is removed', () => {
    // prd 3.11.2 remove
    const o = removeSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'b');

    expect(slidesOf(o)).toEqual(['a', 'c']);
    expect(o.carousels[KEY]?.removed).toEqual(['b']);
  });

  it('ignores the removal when it would empty the carousel', () => {
    // prd 2.3: a removal that would empty the carousel is ignored
    const o = removeSlide(EMPTY_PLAN_OVERRIDES, KEY, ['a'], 'a');

    expect(o).toBe(EMPTY_PLAN_OVERRIDES);
  });

  it('removes the origin instead of chaining when the slide was a replacement', () => {
    const replaced = replaceSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'b', 'd', false);

    const o = removeSlide(replaced, KEY, ['a', 'd', 'c'], 'd');

    expect(o.carousels[KEY]?.replaced).toBeUndefined();
    expect(o.carousels[KEY]?.removed).toEqual(['b']);
    expect(slidesOf(o)).toEqual(['a', 'c']);
  });
});

describe('replaceSlide', () => {
  it('puts the alternate at the replaced slide position', () => {
    // prd 3.11.2 replace from alternates
    const o = replaceSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'b', 'd', false);

    expect(slidesOf(o)).toEqual(['a', 'd', 'c']);
    expect(o.restored).toEqual([]);
  });

  it('writes restored and replaced when the alternate is an excluded near-duplicate', () => {
    // prd 2.3, prd 3.7.5: restored: [id] + replaced[from] = id
    const o = replaceSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'b', 'nd', true);

    expect(o.restored).toEqual(['nd']);
    expect(o.carousels[KEY]?.replaced).toEqual({ b: 'nd' });
  });

  it('collapses a chain to its origin when a replacement is replaced again', () => {
    const first = replaceSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'b', 'd', false);

    const o = replaceSlide(first, KEY, ['a', 'd', 'c'], 'd', 'e', false);

    expect(o.carousels[KEY]?.replaced).toEqual({ b: 'e' });
    expect(slidesOf(o)).toEqual(['a', 'e', 'c']);
  });

  it('drops the entry when the original slide is chosen back', () => {
    const first = replaceSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'b', 'd', false);

    const o = replaceSlide(first, KEY, ['a', 'd', 'c'], 'd', 'b', false);

    expect(o.carousels[KEY]?.replaced).toBeUndefined();
    expect(slidesOf(o)).toEqual(['a', 'b', 'c']);
  });

  it('brings a removed generated slide back at the replaced position', () => {
    const removed = removeSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'b');

    const o = replaceSlide(removed, KEY, ['a', 'c'], 'c', 'b', false);

    expect(slidesOf(o)).toEqual(['a', 'b']);
  });

  it('applies when the alternate is a generated slide replaced away earlier', () => {
    const away = replaceSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'c', 'd', false);
    const swapped = replaceSlide(away, KEY, ['a', 'b', 'd'], 'a', 'e', false);

    const o = replaceSlide(swapped, KEY, ['e', 'b', 'd'], 'e', 'c', false);

    expect(slidesOf(o)).toEqual(['c', 'b', 'd']);
  });

  it('keeps the cover when the cover slide is replaced', () => {
    const o = replaceSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'a', 'e', false);

    expect(slidesOf(o)).toEqual(['e', 'b', 'c']);
    expect(o.carousels[KEY]?.coverId).toBe('e');
  });
});

describe('setSlideMode', () => {
  it('forces fit for the slide when toggled', () => {
    // prd 3.8, prd 3.11.2 toggle crop/fit
    const o = setSlideMode(EMPTY_PLAN_OVERRIDES, KEY, 'b', 'fit');

    const { plan } = applyOverrides(PLAN, o, ITEMS);
    expect(plan.chapters[0]?.carousel?.slides[1]?.mode).toBe('fit');
  });
});

describe('setTitle', () => {
  it('stores the trimmed title when the chapter is renamed', () => {
    // prd 3.11.2 rename
    const o = setTitle(EMPTY_PLAN_OVERRIDES, SUMMARY_KEY, '  Итоги  ');

    expect(o.carousels[SUMMARY_KEY]?.title).toBe('Итоги');
  });

  it('removes the override when the title is blank', () => {
    const named = setTitle(EMPTY_PLAN_OVERRIDES, KEY, 'Рим');

    const o = setTitle(named, KEY, '   ');

    expect(o.carousels[KEY]).toBeUndefined();
  });
});

describe('setExcludedFromExport', () => {
  it('lists the carousel in skipCarousels when excluded', () => {
    // prd 2.3 excludedFromExport, prd 3.11.1
    const o = setExcludedFromExport(EMPTY_PLAN_OVERRIDES, KEY, true);

    expect(applyOverrides(PLAN, o, ITEMS).skipCarousels).toEqual([KEY]);
  });

  it('drops the flag when the carousel is included again', () => {
    const excluded = setExcludedFromExport(EMPTY_PLAN_OVERRIDES, KEY, true);

    const o = setExcludedFromExport(excluded, KEY, false);

    expect(o.carousels[KEY]).toBeUndefined();
  });
});

describe('suspects', () => {
  it('confirms every suspect when «Исключить все» is used', () => {
    // prd 3.11.6 → confirmedSuspects
    const cleared = clearSuspect(EMPTY_PLAN_OVERRIDES, 's1');

    const o = confirmSuspects(cleared, ['s1', 's2']);

    expect(o.confirmedSuspects).toEqual(['s1', 's2']);
    expect(o.clearedSuspects).toEqual([]);
  });

  it('moves a confirmed suspect to clearedSuspects when «Оставить» is used', () => {
    // prd 3.11.6 → clearedSuspects; the two lists stay disjoint (prd 2.3)
    const confirmed = confirmSuspects(EMPTY_PLAN_OVERRIDES, ['s1']);

    const o = clearSuspect(confirmed, 's1');

    expect(o.clearedSuspects).toEqual(['s1']);
    expect(o.confirmedSuspects).toEqual([]);
  });
});
