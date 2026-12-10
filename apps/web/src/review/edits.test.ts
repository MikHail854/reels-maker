import {
  applyOverrides,
  CAPTION_TEXT_MAX,
  CAROUSEL_SIZE_MAX,
  EMPTY_PLAN_OVERRIDES,
  IDENTITY_COLOR,
  isEnhanceEnabled,
  type PhotoItem,
  parsePlanOverrides,
  type PlanOverrides,
  reviewGroups,
  safeParsePlanOverrides,
  type Slide,
  SUMMARY_KEY,
  type TripPlan,
} from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import {
  addSlide,
  carouselEnhanceOn,
  clearSuspect,
  confirmSuspects,
  moveCarousel,
  moveSlide,
  nextCaptionVariant,
  removeSlide,
  replaceSlide,
  restoreCarousel,
  setCarouselEnhance,
  setCaptionText,
  setCover,
  setEnhanceStrength,
  setExcludedFromExport,
  setItemEnhance,
  setSlideMode,
  setTitle,
  setTripEnhance,
  tripEnhanceOn,
} from './edits';
import { may, planOf, UTC_START } from './testPlan';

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
    color: IDENTITY_COLOR,
  };
}

/** One chapter: kept a–e, generated carousel a, b, c; alternates d, e. */
const PLAN: TripPlan = {
  version: 1,
  seed: 1,
  look: 'natural',
  carouselSize: 3,
  format: '4:5',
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

describe('restoreCarousel', () => {
  // prd 3.22.13.3: «Вернуть» restores the carousel's entry as it was before the removal
  it('restores the slides and the entry when the snapshot is put back after a removal', () => {
    const before = moveSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 2, 0);
    const snapshot = before.carousels[KEY];
    const removed = removeSlide(before, KEY, ['c', 'a', 'b'], 'a');

    const o = restoreCarousel(removed, KEY, snapshot);

    expect(o.carousels[KEY]).toEqual(snapshot);
    expect(slidesOf(o)).toEqual(['c', 'a', 'b']);
  });

  it('deletes the entry when the carousel had none before the removal', () => {
    const removed = removeSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'b');

    const o = restoreCarousel(removed, KEY, undefined);

    expect(KEY in o.carousels).toBe(false);
    expect(slidesOf(o)).toEqual(ORDER);
  });

  // prd 3.22.13.3: other carousels' edits made meanwhile are kept
  it('keeps the edits of other carousels when it restores one carousel', () => {
    const removed = removeSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'b');
    const meanwhile = setTitle(removed, 'chapter:other', 'Рим');

    const o = restoreCarousel(meanwhile, KEY, undefined);

    expect(o.carousels['chapter:other']).toEqual({ title: 'Рим' });
    expect(KEY in o.carousels).toBe(false);
  });

  it('returns the same overrides when the entry is already the snapshot', () => {
    const o = restoreCarousel(EMPTY_PLAN_OVERRIDES, KEY, undefined);

    expect(o).toBe(EMPTY_PLAN_OVERRIDES);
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

describe('setCaptionText', () => {
  it('stores the trimmed text when the caption is edited', () => {
    // prd 3.22.8.1: editing writes `text`
    const o = setCaptionText(EMPTY_PLAN_OVERRIDES, KEY, '  Вечер у моря 🌊 ');

    expect(o.carousels[KEY]?.caption).toEqual({ text: 'Вечер у моря 🌊' });
    expect(safeParsePlanOverrides(o).ok).toBe(true);
  });

  it('removes the text and keeps the variant when the field is cleared', () => {
    // prd 3.22.8.1: clearing the field removes `text`
    const edited = setCaptionText(nextCaptionVariant(EMPTY_PLAN_OVERRIDES, KEY), KEY, 'Своя');

    const o = setCaptionText(edited, KEY, '   ');

    expect(o.carousels[KEY]?.caption).toEqual({ variant: 1 });
  });

  it('drops the carousel override when a cleared caption leaves nothing', () => {
    const edited = setCaptionText(EMPTY_PLAN_OVERRIDES, KEY, 'Своя');

    const o = setCaptionText(edited, KEY, '');

    expect(o.carousels[KEY]).toBeUndefined();
  });

  it('keeps the other carousel edits when the caption changes', () => {
    const titled = setTitle(EMPTY_PLAN_OVERRIDES, KEY, 'Рим');

    const o = setCaptionText(titled, KEY, 'Своя');

    expect(o.carousels[KEY]).toEqual({ title: 'Рим', caption: { text: 'Своя' } });
  });

  it('cuts the text to 2200 chars when it is longer', () => {
    // prd 3.22.8.1: text 1..2200 chars
    const o = setCaptionText(EMPTY_PLAN_OVERRIDES, KEY, 'я'.repeat(CAPTION_TEXT_MAX + 5));

    expect(o.carousels[KEY]?.caption?.text).toHaveLength(CAPTION_TEXT_MAX);
    expect(safeParsePlanOverrides(o).ok).toBe(true);
  });

  it('cuts by code points without splitting an emoji when the text has emoji', () => {
    // prd 3.22.8.1: 2200 chars, an emoji is one char (no lone surrogate at the cut)
    const o = setCaptionText(EMPTY_PLAN_OVERRIDES, KEY, '🌊'.repeat(CAPTION_TEXT_MAX + 1));

    expect([...(o.carousels[KEY]?.caption?.text ?? '')]).toEqual(
      Array.from({ length: CAPTION_TEXT_MAX }, () => '🌊'),
    );
    expect(safeParsePlanOverrides(o).ok).toBe(true);
  });

  it('returns the same overrides when the text does not change', () => {
    const edited = setCaptionText(EMPTY_PLAN_OVERRIDES, KEY, 'Своя');

    expect(setCaptionText(edited, KEY, ' Своя ')).toBe(edited);
    expect(setCaptionText(EMPTY_PLAN_OVERRIDES, KEY, '')).toBe(EMPTY_PLAN_OVERRIDES);
  });
});

describe('nextCaptionVariant', () => {
  it('sets variant 1 when no variant was chosen', () => {
    // prd 3.22.8.1: «Другой вариант» sets variant + 1
    const o = nextCaptionVariant(EMPTY_PLAN_OVERRIDES, SUMMARY_KEY);

    expect(o.carousels[SUMMARY_KEY]?.caption).toEqual({ variant: 1 });
  });

  it('increments the variant and removes the text when the caption was edited', () => {
    // prd 3.22.8.1: «Другой вариант» removes `text`
    const edited = setCaptionText(nextCaptionVariant(EMPTY_PLAN_OVERRIDES, KEY), KEY, 'Своя');

    const o = nextCaptionVariant(edited, KEY);

    expect(o.carousels[KEY]?.caption).toEqual({ variant: 2 });
    expect(safeParsePlanOverrides(o).ok).toBe(true);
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

/** prd 3.19.4: every builder result must pass `parsePlanOverrides`. */
function expectValid(o: PlanOverrides): void {
  expect(safeParsePlanOverrides(o).ok).toBe(true);
}

/** Effective slide ids of `plan` after applying `o`. */
function slidesIn(plan: TripPlan, o: PlanOverrides): string[] {
  return (
    applyOverrides(plan, o, ITEMS).plan.chapters[0]?.carousel?.slides.map((s) => s.itemId) ?? []
  );
}

describe('addSlide', () => {
  it('appends the photo as the last slide when it is a kept alternate', () => {
    // prd 3.19.4 show: appended to `added`, slideOrder = [...order, id], coverId = order[0]
    const o = addSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'd', 'kept');

    expect(o.carousels[KEY]).toEqual({
      added: ['d'],
      slideOrder: ['a', 'b', 'c', 'd'],
      coverId: 'a',
    });
    expect(slidesOf(o)).toEqual(['a', 'b', 'c', 'd']);
    expectValid(o);
  });

  it('takes a removed generated slide out of removed when it is added back', () => {
    // prd 3.19.4 show: out of `removed` (added ∩ removed stays empty, prd 3.19.1)
    const removed = removeSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'b');

    const o = addSlide(removed, KEY, ['a', 'c'], 'b', 'kept');

    expect(o.carousels[KEY]?.removed).toBeUndefined();
    expect(slidesOf(o)).toEqual(['a', 'c', 'b']);
    expectValid(o);
  });

  it('shows a stale removed id that is not a generated slide', () => {
    // prd 3.19.4 show: a `removed` id that is no longer generated (after a rebuild) is added
    const stale: PlanOverrides = {
      ...EMPTY_PLAN_OVERRIDES,
      carousels: { [KEY]: { removed: ['d'] } },
    };

    const o = addSlide(stale, KEY, ORDER, 'd', 'kept');

    expect(o.carousels[KEY]?.added).toEqual(['d']);
    expect(slidesOf(o)).toEqual(['a', 'b', 'c', 'd']);
    expectValid(o);
  });

  it('also lists the photo in restored when it is an excluded photo', () => {
    // prd 3.19.4 how = "restore" (prd 2.3 restored)
    const o = addSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'nd', 'restore');

    expect(o.restored).toEqual(['nd']);
    expect(o.carousels[KEY]?.added).toEqual(['nd']);
    expectValid(o);
  });

  it('moves the photo to clearedSuspects when it is a confirmed suspect', () => {
    // prd 3.19.4 how = "clearSuspect": out of confirmedSuspects, into clearedSuspects
    const confirmed = confirmSuspects(EMPTY_PLAN_OVERRIDES, ['s1']);

    const o = addSlide(confirmed, KEY, ORDER, 's1', 'clearSuspect');

    expect(o.clearedSuspects).toEqual(['s1']);
    expect(o.confirmedSuspects).toEqual([]);
    expect(o.carousels[KEY]?.added).toEqual(['s1']);
    expectValid(o);
  });

  it('returns the same overrides when the carousel already has 20 slides', () => {
    // prd 3.19.4: no-op when `order` has CAROUSEL_SIZE_MAX = 20 ids
    const full = Array.from({ length: CAROUSEL_SIZE_MAX }, (_, i) => `p${String(i)}`);

    const o = addSlide(EMPTY_PLAN_OVERRIDES, KEY, full, 'd', 'kept');

    expect(o).toBe(EMPTY_PLAN_OVERRIDES);
  });

  it('returns the same overrides when the photo is already a slide', () => {
    // prd 3.19.4: no-op when `order` already contains the id
    const o = addSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'b', 'restore');

    expect(o).toBe(EMPTY_PLAN_OVERRIDES);
  });

  it('keeps added entries when another edit of the carousel follows', () => {
    const added = addSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'd', 'kept');

    const o = setSlideMode(added, KEY, 'a', 'fit');

    expect(o.carousels[KEY]?.added).toEqual(['d']);
  });
});

describe('removeSlide of added slides', () => {
  it('moves the id from added to removed when an added slide is removed', () => {
    // prd 3.19.4 hide
    const added = addSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'd', 'kept');

    const o = removeSlide(added, KEY, ['a', 'b', 'c', 'd'], 'd');

    expect(o.carousels[KEY]?.added).toBeUndefined();
    expect(o.carousels[KEY]?.removed).toEqual(['d']);
    expect(slidesOf(o)).toEqual(['a', 'b', 'c']);
    expectValid(o);
  });

  it('keeps restored when an added excluded photo is removed again', () => {
    // prd 3.19.4: removing an added photo keeps the `restored` entry it caused
    const added = addSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'nd', 'restore');

    const o = removeSlide(added, KEY, ['a', 'b', 'c', 'nd'], 'nd');

    expect(o.restored).toEqual(['nd']);
    expect(o.carousels[KEY]?.added).toBeUndefined();
    expectValid(o);
  });

  it('hides an added id that has become a generated slide', () => {
    // prd 3.19.4 hide: correct whether or not the id is generated (e.g. after «Подобрать другие кадры»)
    const rebuilt: PlanOverrides = {
      ...EMPTY_PLAN_OVERRIDES,
      carousels: { [KEY]: { added: ['b'] } },
    };

    const o = removeSlide(rebuilt, KEY, ORDER, 'b');

    expect(slidesOf(o)).toEqual(['a', 'c']);
    expectValid(o);
  });

  it('does not remove the origin when it is shown as an added slide', () => {
    // prd 3.19.4 hide: replace b → d, add b, remove d (no added ∩ removed)
    const replaced = replaceSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'b', 'd', false);
    const added = addSlide(replaced, KEY, ['a', 'd', 'c'], 'b', 'kept');

    const o = removeSlide(added, KEY, ['a', 'd', 'c', 'b'], 'd');

    expect(o.carousels[KEY]?.removed).toBeUndefined();
    expect(slidesOf(o)).toEqual(['a', 'c', 'b']);
    expectValid(o);
  });
});

describe('replaceSlide of added slides', () => {
  it('rewrites the added entry in place when an added slide is replaced', () => {
    // prd 3.19.4: added[i] = to, `from` → removed, no `replaced`
    const added = addSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'd', 'kept');

    const o = replaceSlide(added, KEY, ['a', 'b', 'c', 'd'], 'd', 'e', false);

    expect(o.carousels[KEY]?.added).toEqual(['e']);
    expect(o.carousels[KEY]?.removed).toEqual(['d']);
    expect(o.carousels[KEY]?.replaced).toBeUndefined();
    expect(slidesOf(o)).toEqual(['a', 'b', 'c', 'e']);
    expectValid(o);
  });

  it('does not duplicate the target when it is a stale entry of added', () => {
    // prd 3.19.1: added ids stay unique
    const stale: PlanOverrides = {
      ...EMPTY_PLAN_OVERRIDES,
      carousels: { [KEY]: { added: ['e', 'd'] } },
    };
    const plan: TripPlan = {
      ...PLAN,
      suspects: [{ itemId: 'e', reason: 'document' }], // e is not addable, so a stale entry
    };

    const o = replaceSlide(stale, KEY, ['a', 'b', 'c', 'd'], 'd', 'e', false);

    expect(o.carousels[KEY]?.added).toEqual(['e']);
    expect(slidesIn(plan, o)).toEqual(['a', 'b', 'c']);
    expectValid(o);
  });

  it('shows a removed added photo again when it replaces a slide', () => {
    // prd 3.19.4: to ∈ removed → show(to) + hide(from); the slide count is unchanged
    const added = addSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'd', 'kept');
    const removed = removeSlide(added, KEY, ['a', 'b', 'c', 'd'], 'd');

    const o = replaceSlide(removed, KEY, ['a', 'b', 'c'], 'b', 'd', false);

    expect(slidesOf(o)).toEqual(['a', 'd', 'c']);
    expectValid(o);
  });

  it('brings a removed generated slide back when an added slide is replaced by it', () => {
    // prd 3.19.4: to ∈ removed → show(to) + hide(from)
    const removed = removeSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 'b');
    const added = addSlide(removed, KEY, ['a', 'c'], 'd', 'kept');

    const o = replaceSlide(added, KEY, ['a', 'c', 'd'], 'd', 'b', false);

    expect(slidesOf(o)).toEqual(['a', 'c', 'b']);
    expectValid(o);
  });

  it('keeps clearedSuspects when an added suspect is replaced', () => {
    // prd 3.19.4: replacing an added photo keeps the `clearedSuspects` entry it caused
    const added = addSlide(EMPTY_PLAN_OVERRIDES, KEY, ORDER, 's1', 'clearSuspect');

    const o = replaceSlide(added, KEY, ['a', 'b', 'c', 's1'], 's1', 'e', false);

    expect(o.clearedSuspects).toEqual(['s1']);
    expect(o.carousels[KEY]?.added).toEqual(['e']);
    expectValid(o);
  });
});

describe('enhance switches', () => {
  const OTHER = 'chapter:b';

  /** Trip off, carousel KEY on, photo a off, photo z (another carousel) on. */
  function mixed(): PlanOverrides {
    let o = setTripEnhance(EMPTY_PLAN_OVERRIDES, false);
    o = setCarouselEnhance(o, KEY, ORDER, true);
    o = setCarouselEnhance(o, OTHER, ['z'], true);
    o = setItemEnhance(o, KEY, 'a', false);
    return setItemEnhance(o, OTHER, 'z', false);
  }

  it('turns the whole trip off when the trip switch is off', () => {
    // prd 3.20.5: items[id] ?? carousels[key] ?? enabled ?? true
    const o = setTripEnhance(EMPTY_PLAN_OVERRIDES, false);

    expect(o.enhance).toEqual({ enabled: false });
    expect(tripEnhanceOn(o)).toBe(false);
    expect(isEnhanceEnabled(o.enhance, KEY, 'a')).toBe(false);
    expect(safeParsePlanOverrides(o).ok).toBe(true);
  });

  it('clears every carousel and photo switch when the trip is switched', () => {
    // prd 3.20.5: switching the trip clears `carousels` and `items`
    const o = setTripEnhance(mixed(), true);

    expect(o.enhance).toBeUndefined();
    expect(isEnhanceEnabled(o.enhance, OTHER, 'z')).toBe(true);
  });

  it('keeps the strength when the trip is switched', () => {
    const o = setTripEnhance(setEnhanceStrength(mixed(), 0.5), false);

    expect(o.enhance).toEqual({ enabled: false, strength: 0.5 });
  });

  it('stores a carousel switch that differs from the trip switch', () => {
    const o = setCarouselEnhance(EMPTY_PLAN_OVERRIDES, KEY, ORDER, false);

    expect(o.enhance).toEqual({ carousels: { [KEY]: false } });
    expect(carouselEnhanceOn(o, KEY)).toBe(false);
    expect(isEnhanceEnabled(o.enhance, KEY, 'b')).toBe(false);
    expect(isEnhanceEnabled(o.enhance, OTHER, 'b')).toBe(true);
    expect(safeParsePlanOverrides(o).ok).toBe(true);
  });

  it('clears only the photo switches of its own slides when a carousel is switched', () => {
    // prd 3.20.5: switching a carousel clears `items` of its slides
    const o = setCarouselEnhance(mixed(), KEY, ORDER, false);

    expect(o.enhance?.items).toEqual({ z: false });
    expect(o.enhance?.carousels).toEqual({ [OTHER]: true });
    expect(isEnhanceEnabled(o.enhance, KEY, 'a')).toBe(false);
  });

  it('drops the carousel entry when it matches the trip switch again', () => {
    const off = setCarouselEnhance(EMPTY_PLAN_OVERRIDES, KEY, ORDER, false);

    const o = setCarouselEnhance(off, KEY, ORDER, true);

    expect(o.enhance).toBeUndefined();
  });

  it('switches one photo across every carousel when the photo switch is used', () => {
    // prd 3.20.5: items[itemId] is per photo
    const o = setItemEnhance(EMPTY_PLAN_OVERRIDES, KEY, 'a', false);

    expect(o.enhance).toEqual({ items: { a: false } });
    expect(isEnhanceEnabled(o.enhance, KEY, 'a')).toBe(false);
    expect(isEnhanceEnabled(o.enhance, SUMMARY_KEY, 'a')).toBe(false);
    expect(isEnhanceEnabled(o.enhance, KEY, 'b')).toBe(true);
    expect(safeParsePlanOverrides(o).ok).toBe(true);
  });

  it('turns a photo on inside a carousel that is off', () => {
    const off = setCarouselEnhance(EMPTY_PLAN_OVERRIDES, KEY, ORDER, false);

    const o = setItemEnhance(off, KEY, 'b', true);

    expect(o.enhance?.items).toEqual({ b: true });
    expect(isEnhanceEnabled(o.enhance, KEY, 'b')).toBe(true);
  });

  it('drops the photo entry when it matches what the photo inherits', () => {
    const off = setItemEnhance(EMPTY_PLAN_OVERRIDES, KEY, 'a', false);

    const o = setItemEnhance(off, KEY, 'a', true);

    expect(o.enhance).toBeUndefined();
  });

  it('passes the overrides schema after a mix of switches', () => {
    expect(safeParsePlanOverrides(setEnhanceStrength(mixed(), 0.3)).ok).toBe(true);
  });
});

describe('setEnhanceStrength', () => {
  it('stores the strength on the 0.1 grid when the slider moves', () => {
    // prd 3.20.5: strength 0..1, step 0.1
    const o = setEnhanceStrength(EMPTY_PLAN_OVERRIDES, 0.34);

    expect(o.enhance).toEqual({ strength: 0.3 });
    expect(safeParsePlanOverrides(o).ok).toBe(true);
  });

  it('stores an exact decimal for every step', () => {
    const values = Array.from({ length: 10 }, (_, i) => i / 10);

    const stored = values.map((v) => setEnhanceStrength(EMPTY_PLAN_OVERRIDES, v).enhance?.strength);

    expect(stored).toEqual([0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]);
    for (const v of values) {
      expect(safeParsePlanOverrides(setEnhanceStrength(EMPTY_PLAN_OVERRIDES, v)).ok).toBe(true);
    }
  });

  it('clamps the strength to 0..1 when the value is out of range', () => {
    expect(setEnhanceStrength(EMPTY_PLAN_OVERRIDES, -0.5).enhance).toEqual({ strength: 0 });
    expect(setEnhanceStrength(EMPTY_PLAN_OVERRIDES, 1.7)).toBe(EMPTY_PLAN_OVERRIDES);
  });

  it('drops the strength when it returns to the default 1', () => {
    const half = setEnhanceStrength(EMPTY_PLAN_OVERRIDES, 0.5);

    const o = setEnhanceStrength(half, 1);

    expect(o.enhance).toBeUndefined();
    expect('enhance' in o).toBe(false);
  });

  it('returns the same overrides when the value is not finite or unchanged', () => {
    const half = setEnhanceStrength(EMPTY_PLAN_OVERRIDES, 0.5);

    expect(setEnhanceStrength(half, Number.NaN)).toBe(half);
    expect(setEnhanceStrength(half, 0.52)).toBe(half);
  });
});

describe('moveCarousel', () => {
  /** Day 1: a, b, c; day 2: d, e. */
  const plan = planOf(
    [
      { id: 'a', dateFrom: may(1, 8) },
      { id: 'b', dateFrom: may(1, 12) },
      { id: 'c', dateFrom: may(1, 18) },
      { id: 'd', dateFrom: may(2, 8) },
      { id: 'e', dateFrom: may(2, 12) },
    ],
    ['a-1'],
  );
  const layoutOf = (o: PlanOverrides) => reviewGroups(plan, o, UTC_START);
  const groupKeys = (o: PlanOverrides) => layoutOf(o).groups.map((g) => [...g.carouselKeys]);

  // prd 3.22.6.6: the group's full new order is written
  it('writes the full new order of the group when a carousel moves within it', () => {
    const next = moveCarousel(EMPTY_PLAN_OVERRIDES, layoutOf(EMPTY_PLAN_OVERRIDES), 'c', 0);

    expect(next.carouselOrder).toEqual(['c', 'a', 'b']);
    expect(groupKeys(next)).toEqual([
      ['c', 'a', 'b'],
      ['d', 'e'],
    ]);
  });

  it('keeps the order of other groups when a carousel moves', () => {
    const first = moveCarousel(EMPTY_PLAN_OVERRIDES, layoutOf(EMPTY_PLAN_OVERRIDES), 'e', 0);

    const next = moveCarousel(first, layoutOf(first), 'a', 2);

    expect(groupKeys(next)).toEqual([
      ['b', 'c', 'a'],
      ['e', 'd'],
    ]);
  });

  // prd 3.22.6.6: dropping elsewhere is refused
  it('returns the overrides unchanged when the target group is another group', () => {
    const layout = layoutOf(EMPTY_PLAN_OVERRIDES);
    const other = layout.groups[1]?.key ?? '';

    const next = moveCarousel(EMPTY_PLAN_OVERRIDES, layout, 'a', 1, other);

    expect(next).toBe(EMPTY_PLAN_OVERRIDES);
  });

  it('returns the overrides unchanged when the index is outside the group', () => {
    const layout = layoutOf(EMPTY_PLAN_OVERRIDES);

    const results = [3, -1].map((to) => moveCarousel(EMPTY_PLAN_OVERRIDES, layout, 'a', to));

    expect(results).toEqual([EMPTY_PLAN_OVERRIDES, EMPTY_PLAN_OVERRIDES]);
  });

  it('returns the overrides unchanged for the summary, an unknown key or a no-op move', () => {
    const layout = layoutOf(EMPTY_PLAN_OVERRIDES);

    const results = [
      moveCarousel(EMPTY_PLAN_OVERRIDES, layout, SUMMARY_KEY, 0),
      moveCarousel(EMPTY_PLAN_OVERRIDES, layout, 'zzz', 0),
      moveCarousel(EMPTY_PLAN_OVERRIDES, layout, 'b', 1),
    ];

    expect(results.every((r) => r === EMPTY_PLAN_OVERRIDES)).toBe(true);
  });

  // prd 3.22.6.6: carouselOrder keys unique; the result is valid overrides
  it('produces overrides that pass parsePlanOverrides when moved repeatedly', () => {
    let o: PlanOverrides = { ...EMPTY_PLAN_OVERRIDES, carouselOrder: ['gone', 'b'] };

    o = moveCarousel(o, layoutOf(o), 'a', 2);
    o = moveCarousel(o, layoutOf(o), 'e', 0);
    o = moveCarousel(o, layoutOf(o), 'a', 0);

    expect(parsePlanOverrides(o)).toEqual(o);
    expect(new Set(o.carouselOrder).size).toBe(o.carouselOrder?.length);
    expect(groupKeys(o)).toEqual([
      ['a', 'b', 'c'],
      ['e', 'd'],
    ]);
  });
});
