import { beforeEach, describe, expect, it } from 'vitest';

import {
  applyOverrides,
  buildPlan,
  type Carousel,
  carouselSchema,
  COVER_OPTIONS_MAX,
  type MediaItem,
  type PlanOverrides,
  type TripPlan,
} from '../src/index';
import {
  BASE_TIME_MS,
  makeDistinctPhotos,
  makeFeatures,
  makeOverrides,
  makeSlide,
  resetFactories,
} from './factories';

const DAY_MS = 86_400_000;

/**
 * Two days of `perDay` distinct photos with equal aesthetics (equal strength, so the quality
 * floor of prd 3.16.5 keeps them all): two chapter carousels and a summary.
 */
function trip(perDay: number): MediaItem[] {
  return [
    ...makeDistinctPhotos(perDay, BASE_TIME_MS),
    ...makeDistinctPhotos(perDay, BASE_TIME_MS + DAY_MS, {}, perDay),
  ].map((p) => ({ ...p, features: makeFeatures({ ...p.features, aesthetic: 6 }) }));
}

function build(items: ReadonlyArray<MediaItem>, carouselSize: number): TripPlan {
  return buildPlan({
    items,
    preExcluded: [],
    undated: [],
    settings: { carouselSize, look: 'natural', seed: 5 },
    geo: null,
    fallbackOffsetMin: 0,
    overrides: makeOverrides(),
  });
}

function carouselsOf(plan: TripPlan): Carousel[] {
  return [
    ...plan.chapters.flatMap((c) => (c.carousel === null ? [] : [c.carousel])),
    ...(plan.summary === null ? [] : [plan.summary.carousel]),
  ];
}

function ids(carousel: Carousel | null | undefined): string[] {
  return carousel?.slides.map((s) => s.itemId) ?? [];
}

function edit(plan: TripPlan, items: ReadonlyArray<MediaItem>, overrides: PlanOverrides): TripPlan {
  return applyOverrides(plan, overrides, items).plan;
}

function issues(value: unknown): string[] {
  const result = carouselSchema.safeParse(value);
  return result.success ? [] : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
}

beforeEach(() => {
  resetFactories();
});

describe('buildPlan coverOptions', () => {
  // prd 3.16.7
  it('fills the first 5 slide ids of the automatic order when carousels have more slides', () => {
    const plan = build(trip(8), 8);

    const carousels = carouselsOf(plan);

    expect(plan.summary).not.toBeNull();
    expect(carousels.length).toBe(3);
    for (const c of carousels) {
      expect(c.slides.length).toBeGreaterThan(COVER_OPTIONS_MAX);
      expect(c.coverOptions).toEqual(ids(c).slice(0, COVER_OPTIONS_MAX));
    }
  });

  // prd 3.16.7: the cover is the first option, ids are unique
  it('starts with the cover and repeats no id when filled', () => {
    const plan = build(trip(8), 8);

    const carousels = carouselsOf(plan);

    for (const c of carousels) {
      expect(c.coverOptions[0]).toBe(c.coverId);
      expect(new Set(c.coverOptions).size).toBe(c.coverOptions.length);
    }
  });

  // prd 3.16.7
  it('lists every slide when a carousel has fewer than 5 slides', () => {
    const plan = build(trip(6), 3);

    const carousels = carouselsOf(plan);

    expect(carousels.length).toBe(3);
    for (const c of carousels) {
      expect(c.slides.length).toBe(3);
      expect(c.coverOptions).toEqual(ids(c));
    }
  });
});

describe('applyOverrides coverOptions', () => {
  // prd 3.16.7: coverOptions record the automatic order, so the old cover stays offered
  it('keeps coverOptions when the user changes the cover', () => {
    const items = trip(8);
    const plan = build(items, 8);
    const chapter = plan.chapters[0];
    const newCover = ids(chapter?.carousel)[3] ?? '';

    const after = edit(
      plan,
      items,
      makeOverrides({ carousels: { [chapter?.id ?? '']: { coverId: newCover } } }),
    );

    expect(after.chapters[0]?.carousel?.coverId).toBe(newCover);
    expect(after.chapters[0]?.carousel?.coverOptions).toEqual(chapter?.carousel?.coverOptions);
  });

  // prd 3.16.7: options are not required to be current slides; the UI filters them
  it('keeps coverOptions when the user removes an option slide', () => {
    const items = trip(8);
    const plan = build(items, 8);
    const removed = ids(plan.summary?.carousel)[1] ?? '';

    const after = edit(
      plan,
      items,
      makeOverrides({ carousels: { summary: { removed: [removed] } } }),
    );

    expect(ids(after.summary?.carousel)).not.toContain(removed);
    expect(after.summary?.carousel.coverOptions).toEqual(plan.summary?.carousel.coverOptions);
    expect(after.summary?.carousel.coverOptions).toContain(removed);
  });
});

describe('carouselSchema coverOptions', () => {
  const slides = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => makeSlide(id));

  // prd 2.3: default [] so older persisted shapes parse
  it('defaults coverOptions to [] when the field is missing', () => {
    const parsed = carouselSchema.parse({ coverId: 'a', slides });

    expect(parsed.coverOptions).toEqual([]);
  });

  // prd 2.3, prd 3.16.7
  it('rejects more than 5 cover options', () => {
    const value = { coverId: 'a', slides, coverOptions: ['a', 'b', 'c', 'd', 'e', 'f'] };

    const found = issues(value);

    expect(found.some((i) => i.startsWith('coverOptions:'))).toBe(true);
  });

  // prd 3.16.7
  it('rejects duplicate cover options', () => {
    const value = { coverId: 'a', slides, coverOptions: ['a', 'b', 'a'] };

    const found = issues(value);

    expect(found).toContain('coverOptions.2: carousel coverOptions must be unique');
  });

  // prd 3.16.7: overrides may remove slides, so options need not be current slides
  it('accepts cover options that are not current slides', () => {
    const value = { coverId: 'a', slides, coverOptions: ['a', 'gone'] };

    const found = issues(value);

    expect(found).toEqual([]);
  });
});
