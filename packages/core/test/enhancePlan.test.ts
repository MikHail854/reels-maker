import { beforeEach, describe, expect, it } from 'vitest';

import {
  applyOverrides,
  buildPlan,
  type Carousel,
  type Chapter,
  type EnhanceOverride,
  enhanceSlides,
  IDENTITY_COLOR,
  type MediaItem,
  type PhotoItem,
  photoEnhance,
  type PlanOverrides,
  SUMMARY_KEY,
  type TripPlan,
  withStrength,
} from '../src/index';
import {
  BASE_TIME_MS,
  makeDistinctPhotos,
  makeFeatures,
  makeOverrides,
  makeToneAt,
  resetFactories,
} from './factories';

const DAY_MS = 86_400_000;
/** Median luma and mid-tone RGB per photo index (cycled): varied light and temperature. */
const TONES = [
  [0.2, [0.62, 0.5, 0.4]],
  [0.55, [0.45, 0.5, 0.58]],
  [0.35, [0.5, 0.5, 0.5]],
  [0.7, [0.56, 0.5, 0.44]],
  [0.3, [0.42, 0.5, 0.6]],
] as const;

type Trip = { readonly items: MediaItem[]; readonly plan: TripPlan };

function build(items: ReadonlyArray<MediaItem>, overrides = makeOverrides()): TripPlan {
  return buildPlan({
    items,
    preExcluded: [],
    undated: [],
    settings: { carouselSize: 3, look: 'natural', seed: 5 },
    geo: null,
    fallbackOffsetMin: 0,
    overrides,
  });
}

function toned(photo: PhotoItem, i: number): PhotoItem {
  const [median, midMean] = TONES[i % TONES.length] ?? TONES[0];
  const tone = makeToneAt(median, midMean);
  return { ...photo, features: makeFeatures({ ...photo.features, tone, colorfulness: 0.15 }) };
}

/** Two days of 6 distinct photos with varied tone: two chapter carousels of 3 and a summary. */
function tonedTrip(): Trip {
  const day1 = makeDistinctPhotos(6, BASE_TIME_MS);
  const day2 = makeDistinctPhotos(6, BASE_TIME_MS + DAY_MS, {}, 6);
  const items = [...day1, ...day2].map(toned);
  return { items, plan: build(items) };
}

function apply(t: Trip, overrides: PlanOverrides): TripPlan {
  return applyOverrides(t.plan, overrides, t.items).plan;
}

function chapterAt(plan: TripPlan, index: number): Chapter {
  const chapter = plan.chapters[index];
  if (chapter === undefined) throw new Error(`no chapter ${index}`);
  return chapter;
}

function carouselOf(plan: TripPlan, index: number): Carousel {
  const carousel = chapterAt(plan, index).carousel;
  if (carousel === null) throw new Error(`chapter ${index} has no carousel`);
  return carousel;
}

function summaryOf(plan: TripPlan): Carousel {
  if (plan.summary === null) throw new Error('no summary');
  return plan.summary.carousel;
}

function photosOf(items: ReadonlyArray<MediaItem>): Map<string, PhotoItem> {
  return new Map(items.filter((i): i is PhotoItem => i.kind === 'photo').map((p) => [p.id, p]));
}

/** Expected colors of `carousel` per prd 3.20.3–3.20.5. */
function expectedColors(
  t: Trip,
  carousel: Carousel,
  key: string,
  enhance?: EnhanceOverride,
): unknown[] {
  return enhanceSlides(carousel.slides, key, photosOf(t.items), enhance).map((s) => s.color);
}

function colors(carousel: Carousel): unknown[] {
  return carousel.slides.map((s) => s.color);
}

beforeEach(() => {
  resetFactories();
});

describe('buildPlan — slide colors', () => {
  // prd 3.20.3–3.20.4: per-photo estimate + harmonization per carousel, chapters and summary
  it('gives every carousel the harmonized enhance colors', () => {
    const t = tonedTrip();

    const chapter = carouselOf(t.plan, 0);

    expect(colors(chapter)).toEqual(expectedColors(t, chapter, chapterAt(t.plan, 0).id));
    expect(colors(summaryOf(t.plan))).toEqual(expectedColors(t, summaryOf(t.plan), SUMMARY_KEY));
    expect(colors(chapter)).not.toContainEqual(IDENTITY_COLOR);
  });

  // prd 3.20.4: harmonization changes the per-photo estimate
  it('differs from the per-photo estimate when the slides differ in tone', () => {
    const t = tonedTrip();
    const photos = photosOf(t.items);

    const chapter = carouselOf(t.plan, 0);

    const perPhoto = chapter.slides.map((s) => photoEnhance(photos.get(s.itemId)));
    expect(colors(chapter)).not.toEqual(perPhoto);
  });

  // prd 3.20.5: buildPlan output == applyOverrides with empty overrides
  it('equals the colors applyOverrides produces without overrides', () => {
    const t = tonedTrip();

    expect(apply(t, makeOverrides())).toEqual(t.plan);
  });

  // reels-conventions §2
  it('is deterministic', () => {
    const t = tonedTrip();

    expect(build(t.items)).toEqual(t.plan);
  });

  // prd 3.20.5: buildPlan ignores overrides.enhance (applied by applyOverrides)
  it('does not apply enhance overrides itself', () => {
    const t = tonedTrip();

    expect(build(t.items, makeOverrides({ enhance: { enabled: false } }))).toEqual(t.plan);
  });
});

describe('applyOverrides — enhance', () => {
  // prd 3.20.5: off → identity, also no WB
  it('gives every slide the identity when the trip switch is off', () => {
    const t = tonedTrip();

    const plan = apply(t, makeOverrides({ enhance: { enabled: false } }));

    const all = [summaryOf(plan), carouselOf(plan, 0), carouselOf(plan, 1)].flatMap(colors);
    expect(all).toEqual(all.map(() => IDENTITY_COLOR));
  });

  // prd 3.20.5: carousel switch
  it('switches off one carousel only', () => {
    const t = tonedTrip();
    const key = chapterAt(t.plan, 0).id;

    const plan = apply(t, makeOverrides({ enhance: { carousels: { [key]: false } } }));

    expect(colors(carouselOf(plan, 0))).toEqual([IDENTITY_COLOR, IDENTITY_COLOR, IDENTITY_COLOR]);
    expect(colors(carouselOf(plan, 1))).toEqual(colors(carouselOf(t.plan, 1)));
    expect(colors(summaryOf(plan))).toEqual(colors(summaryOf(t.plan)));
  });

  // prd 3.20.5: precedence item > carousel > trip
  it('lets an item switch win over the carousel and trip switches', () => {
    const t = tonedTrip();
    const chapter = carouselOf(t.plan, 0);
    const [on, off] = chapter.slides.map((s) => s.itemId) as [string, string];
    const key = chapterAt(t.plan, 0).id;
    const enhance = {
      enabled: false,
      carousels: { [key]: true },
      items: { [on]: true, [off]: false },
    };

    const plan = apply(t, makeOverrides({ enhance }));

    const edited = carouselOf(plan, 0);
    expect(edited.slides[0]?.color).toEqual(chapter.slides[0]?.color);
    expect(edited.slides[1]?.color).toEqual(IDENTITY_COLOR);
    expect(edited.slides[2]?.color).toEqual(chapter.slides[2]?.color);
    expect(colors(carouselOf(plan, 1))).toEqual([IDENTITY_COLOR, IDENTITY_COLOR, IDENTITY_COLOR]);
  });

  // prd 3.20.5: strength
  it('scales every slide by the strength', () => {
    const t = tonedTrip();

    const plan = apply(t, makeOverrides({ enhance: { strength: 0.4 } }));

    const chapter = carouselOf(t.plan, 0);
    expect(colors(carouselOf(plan, 0))).toEqual(
      chapter.slides.map((s) => withStrength(s.color, 0.4)),
    );
  });

  // prd 3.20.5: added slides get colors; the edited set is re-harmonized
  it('colors an added slide and re-harmonizes the carousel', () => {
    const t = tonedTrip();
    const chapter = chapterAt(t.plan, 0);
    const slideSet = new Set(carouselOf(t.plan, 0).slides.map((s) => s.itemId));
    const added = chapter.itemIds.find((id) => !slideSet.has(id)) ?? '';

    const plan = apply(t, makeOverrides({ carousels: { [chapter.id]: { added: [added] } } }));

    const edited = carouselOf(plan, 0);
    expect(edited.slides.at(-1)?.itemId).toBe(added);
    expect(edited.slides.at(-1)?.color).not.toEqual(IDENTITY_COLOR);
    expect(colors(edited)).toEqual(expectedColors(t, edited, chapter.id));
  });

  // prd 3.20.5: replaced slides get colors
  it('colors a replacement slide', () => {
    const t = tonedTrip();
    const chapter = chapterAt(t.plan, 0);
    const from = carouselOf(t.plan, 0).slides[1]?.itemId ?? '';
    const to = chapter.alternates[0] ?? '';

    const plan = apply(
      t,
      makeOverrides({ carousels: { [chapter.id]: { replaced: { [from]: to } } } }),
    );

    const edited = carouselOf(plan, 0);
    expect(edited.slides[1]?.itemId).toBe(to);
    expect(colors(edited)).toEqual(expectedColors(t, edited, chapter.id));
  });

  // prd 3.20.4: a carousel edited down to one slide is not harmonized
  it('keeps the per-photo estimate when removals leave one slide', () => {
    const t = tonedTrip();
    const chapter = chapterAt(t.plan, 0);
    const [first, ...rest] = carouselOf(t.plan, 0).slides.map((s) => s.itemId);

    const plan = apply(t, makeOverrides({ carousels: { [chapter.id]: { removed: rest } } }));

    const edited = carouselOf(plan, 0);
    expect(edited.slides.map((s) => s.itemId)).toEqual([first]);
    expect(edited.slides[0]?.color).toEqual(photoEnhance(photosOf(t.items).get(first ?? '')));
  });
});
