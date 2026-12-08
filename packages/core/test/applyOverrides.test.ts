import { beforeEach, describe, expect, it } from 'vitest';

import {
  applyOverrides,
  buildPlan,
  type CarouselOverride,
  type Chapter,
  FULL_FRAME,
  type ItemFeatures,
  type MediaItem,
  type PhotoItem,
  type PlanOverrides,
  SUMMARY_ALTERNATES_MAX,
  type TripPlan,
} from '../src/index';
import {
  BASE_TIME_MS,
  makeDistinctPhotos,
  makeFeatures,
  makeOverrides,
  resetFactories,
} from './factories';

const DAY_MS = 86_400_000;
const DOCUMENT = { travel: 0.2, screenshot: 0.05, document: 0.7, accidental: 0.05 };

type Trip = { readonly items: MediaItem[]; readonly plan: TripPlan };

function build(items: ReadonlyArray<MediaItem>, overrides: PlanOverrides, seed = 5): TripPlan {
  return buildPlan({
    items,
    preExcluded: [],
    undated: [],
    settings: { carouselSize: 3, look: 'natural', seed },
    geo: null,
    fallbackOffsetMin: 0,
    overrides,
  });
}

function withFeatures(photo: PhotoItem, patch: Partial<ItemFeatures>): PhotoItem {
  return { ...photo, features: makeFeatures({ ...photo.features, ...patch }) };
}

/**
 * Two days with `perDay` distinct photos (two chapters, carouselSize 3, summary). With
 * `suspect`, the last photo of day 1 is a document suspect; with `blurry`, the last photo of
 * day 2 is excluded as blurry (prd 3.15.2).
 */
function trip(
  perDay = 6,
  options: { suspect?: boolean; blurry?: boolean; seed?: number } = {},
): Trip {
  const day1 = makeDistinctPhotos(perDay, BASE_TIME_MS);
  const day2 = makeDistinctPhotos(perDay, BASE_TIME_MS + DAY_MS, {}, perDay);
  if (options.suspect === true) {
    day1[perDay - 1] = withFeatures(day1[perDay - 1] as PhotoItem, { zeroShot: DOCUMENT });
  }
  if (options.blurry === true) {
    day2[perDay - 1] = withFeatures(day2[perDay - 1] as PhotoItem, {
      sharpness: 1,
      sharpnessTileMax: 1,
    });
  }
  const items = [...day1, ...day2];
  return { items, plan: build(items, makeOverrides(), options.seed) };
}

/**
 * One chapter of 6 distinct photos where photo 1 is a lower-quality copy of photo 0 taken
 * 60 s later (near-duplicate, prd 3.4), built with `restored: [copy.id]` when `restore`.
 */
function nearDupTrip(
  restore: boolean,
): Trip & { readonly copyId: string; readonly restored: string[] } {
  const photos = makeDistinctPhotos(6, BASE_TIME_MS);
  const [first, second] = photos as [PhotoItem, PhotoItem];
  const copy = withFeatures(second, {
    embedding: first.features?.embedding ?? null,
    aesthetic: 3.4,
  });
  const items = [first, copy, ...photos.slice(2)];
  const restored = restore ? [copy.id] : [];
  return { items, plan: build(items, makeOverrides({ restored })), copyId: copy.id, restored };
}

/** Applies `edit` to the summary of the trip and returns the effective plan. */
function editSummary(t: Trip, edit: CarouselOverride): TripPlan {
  return applyOverrides(t.plan, makeOverrides({ carousels: { summary: edit } }), t.items).plan;
}

function chapterAt(plan: TripPlan, index: number): Chapter {
  const chapter = plan.chapters[index];
  if (chapter === undefined) throw new Error(`no chapter ${index}`);
  return chapter;
}

function slideIds(chapter: Chapter): string[] {
  return chapter.carousel?.slides.map((s) => s.itemId) ?? [];
}

/** Applies `edit` to chapter `index` of the trip and returns that chapter. */
function editChapter(t: Trip, index: number, edit: CarouselOverride): Chapter {
  const id = chapterAt(t.plan, index).id;
  const overrides = makeOverrides({ carousels: { [id]: edit } });
  return chapterAt(applyOverrides(t.plan, overrides, t.items).plan, index);
}

beforeEach(() => {
  resetFactories();
});

describe('applyOverrides — chapter carousel edits', () => {
  // prd 3.11.2 replace
  it('replaces a slide in place and swaps it with the alternate', () => {
    const t = trip();
    const before = chapterAt(t.plan, 0);
    const [old, alt] = [slideIds(before)[1] ?? '', before.alternates[1] ?? ''];

    const after = editChapter(t, 0, { replaced: { [old]: alt } });

    expect(slideIds(after)[1]).toBe(alt);
    expect(after.alternates[0]).toBe(old);
    expect(after.alternates).not.toContain(alt);
  });

  // prd 3.11.2, prd 3.7.0
  it('ignores a replacement by another chapter photo, a suspect or an existing slide', () => {
    const t = trip(6, { suspect: true });
    const before = chapterAt(t.plan, 0);
    const [old, other] = [slideIds(before)[1] ?? '', slideIds(before)[2] ?? ''];
    const foreign = chapterAt(t.plan, 1).itemIds[0] ?? '';
    const suspect = t.plan.suspects[0]?.itemId ?? '';

    for (const target of [foreign, suspect, other, 'missing']) {
      expect(editChapter(t, 0, { replaced: { [old]: target } })).toEqual(before);
    }
  });

  // prd 3.11.2 remove
  it('moves a removed slide to the alternates front and never empties the carousel', () => {
    const t = trip();
    const ids = slideIds(chapterAt(t.plan, 0));

    const one = editChapter(t, 0, { removed: [ids[1] ?? ''] });
    const all = editChapter(t, 0, { removed: ids });

    expect(slideIds(one)).toEqual([ids[0], ids[2]]);
    expect(one.alternates[0]).toBe(ids[1]);
    expect(slideIds(all)).toEqual([ids[2]]);
    expect(all.carousel?.coverId).toBe(ids[2]);
  });

  // prd 3.11.2 reorder
  it('puts slides listed in slideOrder first and keeps the others in order', () => {
    const t = trip();
    const [a, b, c] = slideIds(chapterAt(t.plan, 0));

    const after = editChapter(t, 0, { slideOrder: [c ?? '', 'stale'] });

    expect(slideIds(after)).toEqual([c, a, b]);
    expect(after.carousel?.coverId).toBe(c);
  });

  // prd 3.11.2 set cover
  it('moves the chosen cover to slide 0', () => {
    const t = trip();
    const [a, b, c] = slideIds(chapterAt(t.plan, 0));

    const after = editChapter(t, 0, { coverId: b ?? '' });

    expect(slideIds(after)).toEqual([b, a, c]);
    expect(after.carousel?.coverId).toBe(b);
  });

  // prd 3.11.2 crop/fit, prd 3.8
  it('recomputes framing for a forced mode', () => {
    const t = trip();
    const [a, b] = slideIds(chapterAt(t.plan, 0));

    const after = editChapter(t, 0, { modes: { [a ?? '']: 'fit', [b ?? '']: 'crop' } });

    expect(after.carousel?.slides[0]).toMatchObject({ mode: 'fit', crop: FULL_FRAME });
    expect(after.carousel?.slides[1]?.mode).toBe('crop');
    expect(after.carousel?.slides[1]?.crop.w).toBeCloseTo(0.6); // 4000×3000 source
  });

  // prd 3.11.2 rename
  it('renames the chapter', () => {
    expect(editChapter(trip(), 1, { title: 'Каппадокия' }).title).toBe('Каппадокия');
  });

  // prd 3.6.5
  it('accepts only the title for a chapter without a carousel', () => {
    const t = trip(2);
    const before = chapterAt(t.plan, 0);

    const after = editChapter(t, 0, { title: 'Вечер', removed: before.itemIds });

    expect(after).toEqual({ ...before, title: 'Вечер' });
  });
});

describe('applyOverrides — near-duplicate alternates', () => {
  /** Replaces chapter slide 1 by the copy with the trip's `restored` list, as the UI does. */
  function replaceByCopy(t: ReturnType<typeof nearDupTrip>): Chapter {
    const chapter = chapterAt(t.plan, 0);
    const old = slideIds(chapter)[1] ?? '';
    const overrides = makeOverrides({
      restored: t.restored,
      carousels: { [chapter.id]: { replaced: { [old]: t.copyId } } },
    });
    return chapterAt(applyOverrides(t.plan, overrides, t.items).plan, 0);
  }

  // prd 2.3, prd 3.11.2, prd 3.11.3
  it('puts a restored near-duplicate into the carousel when it replaces a slide', () => {
    const t = nearDupTrip(true);
    const old = slideIds(chapterAt(t.plan, 0))[1];

    const after = replaceByCopy(t);

    expect(slideIds(after)[1]).toBe(t.copyId);
    expect(after.alternates[0]).toBe(old);
    expect(after.alternates).not.toContain(t.copyId);
  });

  // prd 2.3, prd 3.11.2, prd 3.11.3
  it('ignores a replacement by a near-duplicate that was not restored', () => {
    const t = nearDupTrip(false);
    const before = chapterAt(t.plan, 0);

    const after = replaceByCopy(t);

    expect(before.itemIds).not.toContain(t.copyId);
    expect(before.alternates).toContain(t.copyId);
    expect(after).toEqual(before);
  });
});

describe('applyOverrides — summary', () => {
  // prd 3.11.1, prd 3.7b.3
  it('replaces a summary slide with a kept photo of any chapter', () => {
    const t = trip();
    const summary = t.plan.summary;
    const used = new Set(summary?.carousel.slides.map((s) => s.itemId));
    const target = t.plan.chapters.flatMap((c) => c.itemIds).find((id) => !used.has(id)) ?? '';
    const old = summary?.carousel.slides[1]?.itemId ?? '';

    const { plan } = applyOverrides(
      t.plan,
      makeOverrides({ carousels: { summary: { replaced: { [old]: target }, title: 'Лучшее' } } }),
      t.items,
    );

    expect(plan.summary?.carousel.slides[1]?.itemId).toBe(target);
    expect(plan.summary?.alternates[0]).toBe(old);
    expect(plan.summary?.title).toBe('Лучшее');
  });

  // prd 3.7b.9
  it('keeps at most 30 summary alternates after a removal', () => {
    const t = trip(20);
    const removed = t.plan.summary?.carousel.slides[1]?.itemId ?? '';

    const { plan } = applyOverrides(
      t.plan,
      makeOverrides({ carousels: { summary: { removed: [removed] } } }),
      t.items,
    );

    expect(t.plan.summary?.alternates).toHaveLength(SUMMARY_ALTERNATES_MAX);
    expect(plan.summary?.alternates).toHaveLength(SUMMARY_ALTERNATES_MAX);
    expect(plan.summary?.alternates[0]).toBe(removed);
  });
});

describe('applyOverrides — summary edits', () => {
  function summarySlides(plan: TripPlan): string[] {
    return plan.summary?.carousel.slides.map((s) => s.itemId) ?? [];
  }

  // prd 3.11.1, prd 3.11.2 reorder + set cover
  it('applies slideOrder and then the chosen cover to the summary', () => {
    const t = trip();
    const [a, b, c] = summarySlides(t.plan);

    const plan = editSummary(t, { slideOrder: [c ?? '', b ?? ''], coverId: a ?? '' });

    expect(summarySlides(plan)).toEqual([a, c, b]);
    expect(plan.summary?.carousel.coverId).toBe(a);
  });

  // prd 3.11.1, prd 3.11.2 remove
  it('removes a summary slide to the alternates front and never empties the summary', () => {
    const t = trip();
    const ids = summarySlides(t.plan);

    const one = editSummary(t, { removed: [ids[1] ?? ''] });
    const all = editSummary(t, { removed: ids });

    expect(summarySlides(one)).toHaveLength(ids.length - 1);
    expect(one.summary?.alternates[0]).toBe(ids[1]);
    expect(summarySlides(all)).toHaveLength(1);
  });

  // prd 3.11.1, prd 3.8.5
  it('forces fit on a summary slide', () => {
    const t = trip();
    const id = summarySlides(t.plan)[1] ?? '';

    const plan = editSummary(t, { modes: { [id]: 'fit' } });

    expect(plan.summary?.carousel.slides[1]).toMatchObject({ mode: 'fit', crop: FULL_FRAME });
  });

  // prd 3.7b.3, prd 3.11.1
  it('ignores a summary replacement by an uncleared suspect or an excluded photo', () => {
    const t = trip(6, { suspect: true, blurry: true });
    const old = summarySlides(t.plan)[1] ?? '';
    const suspect = t.plan.suspects[0]?.itemId ?? '';
    const blurry = t.plan.excluded.find((e) => e.reason === 'blurry')?.itemId ?? '';

    expect(suspect).not.toBe('');
    expect(blurry).not.toBe('');
    for (const target of [suspect, blurry]) {
      expect(editSummary(t, { replaced: { [old]: target } }).summary).toEqual(t.plan.summary);
    }
  });
});

describe('applyOverrides — added slides', () => {
  /** Kept photos of chapter `index` that are neither slides nor suspects of the plan. */
  function spare(t: Trip, index: number): string[] {
    const chapter = chapterAt(t.plan, index);
    const taken = new Set([...slideIds(chapter), ...t.plan.suspects.map((s) => s.itemId)]);
    return chapter.itemIds.filter((id) => !taken.has(id));
  }

  // prd 3.19.2, prd 3.8
  it('appends added photos in list order with automatic framing', () => {
    const t = trip();
    const before = slideIds(chapterAt(t.plan, 0));
    const [x, y] = spare(t, 0) as [string, string];

    const after = editChapter(t, 0, { added: [y, x] });

    expect(slideIds(after)).toEqual([...before, y, x]);
    expect(after.carousel?.slides[3]?.mode).toBe('crop');
    expect(after.carousel?.slides[3]?.crop.w).toBeCloseTo(0.6); // 4000×3000 source
  });

  // prd 3.19.2
  it('removes an added photo from the alternates', () => {
    const t = trip();
    const alt = chapterAt(t.plan, 0).alternates[0] ?? '';

    const after = editChapter(t, 0, { added: [alt] });

    expect(slideIds(after)).toContain(alt);
    expect(after.alternates).not.toContain(alt);
  });

  // prd 3.19.2, prd 3.7.0
  it('skips an existing slide, a non-photo id, an excluded photo and an uncleared suspect', () => {
    const t = trip(6, { suspect: true, blurry: true });
    const before = chapterAt(t.plan, 0);
    const slide = slideIds(before)[1] ?? '';
    const suspect = t.plan.suspects[0]?.itemId ?? '';
    const blurry = t.plan.excluded.find((e) => e.reason === 'blurry')?.itemId ?? '';

    expect(suspect).not.toBe('');
    expect(blurry).not.toBe('');
    for (const id of [slide, 'missing', blurry, suspect]) {
      expect(editChapter(t, 0, { added: [id] })).toEqual(before);
    }
  });

  // prd 3.19.2
  it('skips a kept photo that is not among the items', () => {
    const t = trip();
    const [x] = spare(t, 0) as [string];
    const items = t.items.filter((i) => i.id !== x);
    const chapter = chapterAt(t.plan, 0);
    const overrides = makeOverrides({ carousels: { [chapter.id]: { added: [x] } } });

    const after = chapterAt(applyOverrides(t.plan, overrides, items).plan, 0);

    expect(after).toEqual(chapter);
  });

  // prd 3.19.2
  it('accepts a kept photo of another chapter and leaves it in its own chapter', () => {
    const t = trip();
    const [foreign] = spare(t, 1) as [string];
    const id = chapterAt(t.plan, 0).id;
    const overrides = makeOverrides({ carousels: { [id]: { added: [foreign] } } });

    const plan = applyOverrides(t.plan, overrides, t.items).plan;

    expect(slideIds(chapterAt(plan, 0))).toContain(foreign);
    expect(chapterAt(plan, 0).itemIds).toEqual(chapterAt(t.plan, 0).itemIds);
    expect(chapterAt(plan, 1).itemIds).toEqual(chapterAt(t.plan, 1).itemIds);
    expect(chapterAt(plan, 0).alternates).not.toContain(foreign);
    expect(chapterAt(plan, 1).alternates).toEqual(chapterAt(t.plan, 1).alternates);
  });

  // prd 3.19.2: CAROUSEL_SIZE_MAX = 20
  it('stops adding when the carousel reaches 20 slides', () => {
    const t = trip(15);
    const candidates = [...spare(t, 0), ...spare(t, 1)];

    const after = editChapter(t, 0, { added: candidates });

    expect(candidates.length).toBeGreaterThan(17);
    expect(slideIds(after)).toHaveLength(20);
    expect(slideIds(after).slice(3)).toEqual(candidates.slice(0, 17));
  });

  // prd 3.19.2: added → slide order → cover → mode
  it('applies slideOrder, coverId and modes to added slides', () => {
    const t = trip();
    const [a, b, c] = slideIds(chapterAt(t.plan, 0));
    const [x, y] = spare(t, 0) as [string, string];

    const after = editChapter(t, 0, {
      added: [x, y],
      slideOrder: [y, a ?? ''],
      coverId: x,
      modes: { [x]: 'fit' },
    });

    expect(slideIds(after)).toEqual([x, y, a, b, c]);
    expect(after.carousel?.coverId).toBe(x);
    expect(after.carousel?.slides[0]).toMatchObject({ mode: 'fit', crop: FULL_FRAME });
  });

  // prd 3.19.2, prd 3.6.5
  it('ignores added photos for a chapter without a carousel', () => {
    const t = trip(2);
    const before = chapterAt(t.plan, 0);

    const after = editChapter(t, 0, { title: 'Вечер', added: [...before.itemIds] });

    expect(after).toEqual({ ...before, title: 'Вечер' });
  });

  // prd 3.19.2, prd 3.7b
  it('appends any kept photo to the summary and drops it from the summary alternates', () => {
    const t = trip();
    const slides = t.plan.summary?.carousel.slides.map((s) => s.itemId) ?? [];
    const alt = t.plan.summary?.alternates[0] ?? '';
    const other = [...spare(t, 0), ...spare(t, 1)].find((id) => !slides.includes(id) && id !== alt);

    const plan = editSummary(t, { added: [alt, other ?? ''] });

    expect(plan.summary?.carousel.slides.map((s) => s.itemId)).toEqual([...slides, alt, other]);
    expect(plan.summary?.alternates).not.toContain(alt);
  });

  // prd 3.19.2, prd 3.7b.3
  it('skips an uncleared suspect for the summary', () => {
    const t = trip(6, { suspect: true });
    const suspect = t.plan.suspects[0]?.itemId ?? '';

    expect(editSummary(t, { added: [suspect] }).summary).toEqual(t.plan.summary);
  });

  // prd 3.19.5
  it('keeps added photos when the plan is rebuilt with a new seed', () => {
    const first = trip(6, { seed: 1 });
    resetFactories();
    const second = trip(6, { seed: 2 });
    const id = chapterAt(first.plan, 0).id;
    const [foreign] = spare(first, 1) as [string];
    const overrides = makeOverrides({ carousels: { [id]: { added: [foreign] } } });

    const rebuilt = chapterAt(applyOverrides(second.plan, overrides, second.items).plan, 0);

    expect(rebuilt.id).toBe(id);
    expect(slideIds(rebuilt)).toContain(foreign);
  });

  // prd 3.19.5
  it('skips an added photo that is no longer kept after a rebuild', () => {
    const first = trip(6);
    resetFactories();
    const second = trip(6, { blurry: true });
    const blurry = second.plan.excluded.find((e) => e.reason === 'blurry')?.itemId ?? '';
    const chapter = chapterAt(second.plan, 0);
    const overrides = makeOverrides({ carousels: { [chapter.id]: { added: [blurry] } } });

    const rebuilt = chapterAt(applyOverrides(second.plan, overrides, second.items).plan, 0);

    expect(chapterAt(first.plan, 1).itemIds).toContain(blurry);
    expect(rebuilt).toEqual(chapter);
  });
});

describe('applyOverrides — export exclusion and regeneration', () => {
  // prd 3.11.1, prd 3.11.2
  it('lists carousels excluded from export, summary first, ignoring unknown keys', () => {
    const t = trip();
    const chapterId = chapterAt(t.plan, 1).id;
    const overrides = makeOverrides({
      carousels: {
        [chapterId]: { excludedFromExport: true },
        'chapter:gone': { excludedFromExport: true },
        summary: { excludedFromExport: true },
      },
    });

    expect(applyOverrides(t.plan, overrides, t.items).skipCarousels).toEqual([
      'summary',
      chapterId,
    ]);
  });

  // prd 2.3 (overrides survive regeneration), prd 3.11.4
  it('re-applies the same overrides to a plan rebuilt with a new seed', () => {
    const first = trip(6, { seed: 1 });
    resetFactories();
    const second = trip(6, { seed: 2 });
    const chapterId = chapterAt(first.plan, 0).id;
    const cover = slideIds(chapterAt(first.plan, 0))[2] ?? '';
    const overrides = makeOverrides({
      carousels: { [chapterId]: { title: 'Старый город', coverId: cover } },
    });

    const rebuilt = chapterAt(applyOverrides(second.plan, overrides, second.items).plan, 0);

    expect(rebuilt.id).toBe(chapterId);
    expect(rebuilt.title).toBe('Старый город');
    expect(rebuilt.carousel?.coverId).toBe(cover);
  });

  it('returns the plan unchanged when there are no overrides', () => {
    const t = trip();

    expect(applyOverrides(t.plan, makeOverrides(), t.items)).toEqual({
      plan: t.plan,
      skipCarousels: [],
    });
  });
});
