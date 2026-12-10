import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  AppError,
  type Chapter,
  EMPTY_PLAN_OVERRIDES,
  IDENTITY_COLOR,
  parsePlanOverrides,
  parseTripPlan,
  planOverridesSchema,
  RECT_EPSILON,
  type Slide,
  safeParsePlanOverrides,
  safeParseTripPlan,
  type TripPlan,
  tripPlanSchema,
} from '../src/index';
import {
  makeCarousel,
  makeChapter,
  makeExcluded,
  makeFitSlide,
  makeOverrides,
  makePlan,
  makeSlide,
  makeSummary,
} from './factories';

type Schema = { safeParse(value: unknown): z.ZodSafeParseResult<unknown> };

/** `path: code` of every issue reported by `schema` for `value`; empty when valid. */
function issueKeys(schema: Schema, value: unknown): string[] {
  const result = schema.safeParse(value);
  return result.success
    ? []
    : result.error.issues.map((i) => `${i.path.map(String).join('.')}: ${i.code}`);
}

/** `path: code` of every plan issue. */
function planIssueKeys(value: unknown): string[] {
  return issueKeys(tripPlanSchema, value);
}

/** Messages of every plan issue (custom invariants are identified by message). */
function planIssues(value: unknown): string[] {
  const result = tripPlanSchema.safeParse(value);
  return result.success ? [] : result.error.issues.map((i) => i.message);
}

function overrideIssues(value: unknown): string[] {
  const result = planOverridesSchema.safeParse(value);
  return result.success ? [] : result.error.issues.map((i) => i.message);
}

function withChapter(plan: TripPlan, index: number, patch: Partial<Chapter>): TripPlan {
  return {
    ...plan,
    chapters: plan.chapters.map((c, i) => (i === index ? { ...c, ...patch } : c)),
  };
}

/** Plan whose first chapter's carousel is the single `slide`. */
function withSingleSlide(slide: Slide): TripPlan {
  return withChapter(makePlan(), 0, {
    carousel: { coverOptions: [], coverId: slide.itemId, slides: [slide] },
  });
}

function firstChapter(plan: TripPlan): Chapter {
  const chapter = plan.chapters[0];
  if (chapter === undefined) throw new Error('plan has no chapters');
  return chapter;
}

/** Two 20-photo chapters with a summary of their first photos and `count` alternates. */
function planWithSummaryAlternates(count: number): TripPlan {
  const chapters = [makeChapter(1, { photoCount: 20 }), makeChapter(2, { photoCount: 20 })];
  const summary = makeSummary(chapters);
  const slideIds = new Set(summary.carousel.slides.map((s) => s.itemId));
  const alternates = chapters
    .flatMap((c) => c.itemIds)
    .filter((id) => !slideIds.has(id))
    .slice(0, count);
  return makePlan({ carouselSize: 20, chapters, summary: { ...summary, alternates } });
}

const SLIDE_COLOR = 'chapters.0.carousel.slides.0.color';

describe('tripPlanSchema — valid plans', () => {
  // prd 2.3
  it('accepts a plan when summary is null', () => {
    expect(planIssueKeys(makePlan())).toEqual([]);
  });

  // prd 2.3, prd 3.7b
  it('accepts a plan when it has a summary built from two chapter carousels', () => {
    const base = makePlan();

    expect(planIssueKeys({ ...base, summary: makeSummary(base.chapters) })).toEqual([]);
  });

  // prd 2.3, prd 3.8.5
  it('accepts a fit slide when its crop is the full frame', () => {
    const chapter = firstChapter(makePlan());
    const plan = withChapter(makePlan(), 0, {
      carousel: {
        coverOptions: [],
        coverId: 'ch1-p1',
        slides: [makeFitSlide('ch1-p1'), makeSlide('ch1-p2')],
      },
      alternates: chapter.itemIds.slice(2),
    });

    expect(planIssueKeys(plan)).toEqual([]);
  });

  // prd 2.3, prd 3.4.4
  it('accepts excluded items when duplicates carry duplicateOf and other reasons do not', () => {
    const plan = makePlan({
      excluded: [
        makeExcluded('x1', 'near_duplicate', 'ch1-p1'),
        makeExcluded('x2', 'exact_duplicate', 'ch1-p2'),
        makeExcluded('x3', 'blurry'),
      ],
      undated: ['x3', 'ch1-p1'],
    });

    expect(planIssueKeys(plan)).toEqual([]);
  });

  // prd 2.3, prd 3.6.5
  it('accepts a chapter without carousel when it has fewer than 3 photos', () => {
    const plan = makePlan({
      chapters: [
        makeChapter(1),
        makeChapter(2, { photoCount: 2, videoCount: 1 }),
        makeChapter(3, { photoCount: 3 }),
      ],
    });

    expect(planIssueKeys(plan)).toEqual([]);
  });

  // prd 2.3
  it('accepts a chapter when it has only videos and no carousel', () => {
    const plan = makePlan({
      chapters: [makeChapter(1), makeChapter(2, { photoCount: 0, videoCount: 2 })],
    });

    expect(planIssueKeys(plan)).toEqual([]);
  });

  // prd 2.1
  it.each([3, 20])('accepts the plan when carouselSize is the bound %i', (carouselSize) => {
    const plan = makePlan({
      carouselSize,
      chapters: [makeChapter(1, { photoCount: 3 }), makeChapter(2, { photoCount: 3 })],
    });

    expect(planIssueKeys(plan)).toEqual([]);
  });

  // prd 2.3
  it('accepts a chapter when dateFrom equals dateTo', () => {
    const chapter = firstChapter(makePlan());

    expect(planIssueKeys(withChapter(makePlan(), 0, { dateTo: chapter.dateFrom }))).toEqual([]);
  });

  // prd 2.3, prd 3.6.1
  it('accepts consecutive chapters when they start at the same time', () => {
    const plan = makePlan({
      chapters: [makeChapter(1, { dateFrom: 1000 }), makeChapter(2, { dateFrom: 1000 })],
    });

    expect(planIssueKeys(plan)).toEqual([]);
  });

  // prd 2.3, prd 3.10
  it('accepts a place when only the country is known', () => {
    const plan = withChapter(makePlan(), 0, { place: { name: null, country: 'Georgia' } });

    expect(planIssueKeys(plan)).toEqual([]);
  });

  // prd 2.3, prd 3.10
  it('accepts a place when only the name is known', () => {
    const plan = withChapter(makePlan(), 0, { place: { name: 'Tbilisi', country: null } });

    expect(planIssueKeys(plan)).toEqual([]);
  });

  // prd 3.7b.9
  it('accepts summary alternates when they are kept photos not in the summary', () => {
    const base = makePlan();
    const plan = { ...base, summary: { ...makeSummary(base.chapters), alternates: ['ch1-p2'] } };

    expect(planIssueKeys(plan)).toEqual([]);
  });

  // prd 3.7b.9
  it('accepts summary alternates when there are exactly 30', () => {
    const plan = planWithSummaryAlternates(30);

    expect(plan.summary?.alternates).toHaveLength(30);
    expect(planIssueKeys(plan)).toEqual([]);
  });
});

describe('tripPlanSchema — request echo', () => {
  // prd 2.3
  it('rejects the plan when version is not 1', () => {
    expect(planIssueKeys({ ...makePlan(), version: 2 })).toEqual(['version: invalid_value']);
  });

  // prd 2.1
  it('rejects the plan when carouselSize is below 3', () => {
    expect(planIssueKeys(makePlan({ carouselSize: 2 }))).toContain('carouselSize: too_small');
  });

  // prd 2.1
  it('rejects the plan when carouselSize is above 20', () => {
    expect(planIssueKeys(makePlan({ carouselSize: 21 }))).toEqual(['carouselSize: too_big']);
  });

  // prd 2.1
  it.each([
    [-1, 'seed: too_small'],
    [2 ** 32, 'seed: too_big'],
    [1.5, 'seed: invalid_type'],
  ])('rejects the plan when seed is %s', (seed, key) => {
    expect(planIssueKeys(makePlan({ seed }))).toEqual([key]);
  });

  // prd 2.1
  it('rejects the plan when look is unknown', () => {
    expect(planIssueKeys({ ...makePlan(), look: 'sepia' })).toEqual(['look: invalid_value']);
  });
});

describe('tripPlanSchema — carousels', () => {
  // prd 3.19.2: user-added slides may grow a carousel beyond carouselSize
  it('accepts a chapter carousel when it has more slides than carouselSize', () => {
    const plan = makePlan({ carouselSize: 3 });

    expect(firstChapter(plan).carousel?.slides.length).toBeGreaterThan(3);
    expect(planIssues(plan)).toEqual([]);
  });

  // prd 3.19.2
  it('accepts the summary when it has more slides than carouselSize', () => {
    const base = makePlan({
      carouselSize: 3,
      chapters: [makeChapter(1, { photoCount: 3 }), makeChapter(2, { photoCount: 3 })],
    });
    const carousel = makeCarousel(['ch1-p1', 'ch1-p2', 'ch2-p1', 'ch2-p2']);
    const plan = { ...base, summary: { title: 'Trip summary', carousel, alternates: [] } };

    expect(planIssues(plan)).toEqual([]);
  });

  // prd 3.19.2: CAROUSEL_SIZE_MAX = 20
  it('rejects the plan when a carousel has more than 20 slides', () => {
    const chapter = makeChapter(1, { photoCount: 21 });
    const plan = withChapter(makePlan({ carouselSize: 20 }), 0, {
      ...chapter,
      carousel: makeCarousel(chapter.itemIds),
    });

    expect(planIssueKeys(plan)).toEqual(['chapters.0.carousel.slides: too_big']);
  });

  // prd 3.19.2
  it('accepts a carousel when it has exactly 20 slides', () => {
    const chapter = makeChapter(1, { photoCount: 20 });
    const plan = withChapter(makePlan({ carouselSize: 3 }), 0, {
      ...chapter,
      carousel: makeCarousel(chapter.itemIds),
    });

    expect(planIssueKeys(plan)).toEqual([]);
  });

  // prd 2.3
  it('rejects the plan when coverId differs from the first slide', () => {
    const plan = withChapter(makePlan(), 0, {
      carousel: {
        coverOptions: [],
        coverId: 'ch1-p2',
        slides: [makeSlide('ch1-p1'), makeSlide('ch1-p2')],
      },
    });

    expect(planIssues(plan)).toContain('coverId must equal slides[0].itemId');
  });

  // prd 2.3
  it('rejects the plan when a carousel has no slides', () => {
    const plan = withChapter(makePlan(), 0, {
      carousel: { coverOptions: [], coverId: 'ch1-p1', slides: [] },
    });

    expect(planIssueKeys(plan)).toContain('chapters.0.carousel.slides: too_small');
  });

  // prd 2.3
  it('rejects the plan when slide itemIds repeat within a carousel', () => {
    const plan = withChapter(makePlan(), 0, {
      carousel: {
        coverOptions: [],
        coverId: 'ch1-p1',
        slides: [makeSlide('ch1-p1'), makeSlide('ch1-p1')],
      },
    });

    expect(planIssues(plan)).toContain('carousel slide itemIds must be unique');
  });

  // prd 3.19.2: a user-added slide may be a kept photo of another chapter
  it('accepts a chapter slide when it is a kept photo of another chapter', () => {
    const plan = withChapter(makePlan(), 0, {
      carousel: {
        coverOptions: [],
        coverId: 'ch1-p1',
        slides: [makeSlide('ch1-p1'), makeSlide('ch2-p1')],
      },
    });

    expect(planIssues(plan)).toEqual([]);
  });

  // prd 2.3, prd 3.19.2
  it('rejects the plan when a chapter slide is not a kept photo of any chapter', () => {
    const plan = withChapter(makePlan(), 0, {
      carousel: {
        coverOptions: [],
        coverId: 'ch1-p1',
        slides: [makeSlide('ch1-p1'), makeSlide('ghost')],
      },
    });

    expect(planIssueKeys(plan)).toEqual(['chapters.0.carousel.slides.1: custom']);
    expect(planIssues(plan)).toEqual(['carousel slide must be a kept photo of some chapter']);
  });

  // prd 2.3: videos are never carousel slides
  it('rejects a chapter carousel when a slide is a video', () => {
    const chapter = makeChapter(1, { videoCount: 1 });
    const plan = withChapter(makePlan(), 0, {
      ...chapter,
      carousel: makeCarousel(['ch1-p1', 'ch1-v1']),
    });

    expect(planIssues(plan)).toEqual(['carousel slide must be a kept photo of some chapter']);
  });

  // prd 3.7.5
  it('rejects the plan when chapter alternates repeat a carousel slide', () => {
    const plan = withChapter(makePlan(), 0, { alternates: ['ch1-p1'] });

    expect(planIssues(plan)).toEqual(['alternates must not repeat a slide']);
  });

  // prd 3.7.5
  it('rejects the plan when chapter alternates repeat an id', () => {
    const plan = withChapter(makePlan(), 0, {
      carousel: makeCarousel(['ch1-p1', 'ch1-p2']),
      alternates: ['ch1-p3', 'ch1-p3'],
    });

    expect(planIssues(plan)).toEqual(['chapter alternates must be unique']);
  });
});

describe('tripPlanSchema — summary', () => {
  // prd 2.3, prd 3.7b.3
  it('rejects the plan when a summary slide is not a kept photo of any chapter', () => {
    const base = makePlan();
    const summary = { ...makeSummary(base.chapters), carousel: makeCarousel(['ghost']) };

    expect(planIssues({ ...base, summary })).toEqual([
      'summary slide must be a kept photo of some chapter',
    ]);
  });

  // prd 3.7b.1
  it('rejects the plan when it has a summary but fewer than 2 chapter carousels', () => {
    const base = makePlan({ chapters: [makeChapter(1), makeChapter(2, { photoCount: 2 })] });
    const plan = { ...base, summary: makeSummary(base.chapters) };

    expect(planIssues(plan)).toEqual(['summary requires at least 2 chapters with carousels']);
  });

  // prd 3.7b.9
  it('rejects the plan when summary alternates repeat a summary slide', () => {
    const base = makePlan();
    const plan = { ...base, summary: { ...makeSummary(base.chapters), alternates: ['ch1-p1'] } };

    expect(planIssues(plan)).toEqual(['alternates must not repeat a slide']);
  });

  // prd 3.7b.9
  it('rejects summary alternates when there are more than 30', () => {
    expect(planIssueKeys(planWithSummaryAlternates(31))).toEqual(['summary.alternates: too_big']);
  });

  // prd 3.7b.9
  it('rejects summary alternates when they repeat an id', () => {
    const base = makePlan();
    const summary = { ...makeSummary(base.chapters), alternates: ['ch1-p2', 'ch1-p2'] };

    expect(planIssues({ ...base, summary })).toEqual(['summary alternates must be unique']);
  });

  // prd 3.7b.9
  it('rejects summary alternates when one is not a kept photo', () => {
    const base = makePlan({ excluded: [makeExcluded('x1', 'dark')] });
    const summary = { ...makeSummary(base.chapters), alternates: ['x1'] };

    expect(planIssues({ ...base, summary })).toEqual([
      'summary alternate must be a kept photo of some chapter',
    ]);
  });
});

describe('tripPlanSchema — chapters', () => {
  // prd 2.3
  it('rejects the plan when chapter ids repeat', () => {
    const plan = withChapter(makePlan(), 1, { id: 'chapter-1' });

    expect(planIssues(plan)).toEqual(['chapter ids must be unique']);
  });

  // prd 2.3
  it('rejects the plan when a chapter uses the reserved id "summary"', () => {
    const plan = withChapter(makePlan(), 0, { id: 'summary' });

    expect(planIssues(plan)).toEqual(['chapter id "summary" is reserved for the summary']);
  });

  // prd 2.3, prd 3.6.1
  it('rejects the plan when chapters are not chronological', () => {
    const base = makePlan();
    const plan = { ...base, chapters: [...base.chapters].reverse() };

    expect(planIssues(plan)).toEqual(['chapters must be chronological']);
  });

  // prd 2.3
  it('rejects the plan when a chapter ends before it starts', () => {
    const chapter = firstChapter(makePlan());
    const plan = withChapter(makePlan(), 0, { dateTo: chapter.dateFrom - 1 });

    expect(planIssues(plan)).toEqual(['chapter dateFrom must be <= dateTo']);
  });

  // prd 2.3
  it('rejects the plan when an item belongs to two chapters', () => {
    const plan = withChapter(makePlan(), 1, { videoIds: ['ch1-p4'] });

    expect(planIssues(plan)).toEqual(['an item must belong to one chapter']);
  });

  // prd 2.3
  it('rejects the plan when chapter itemIds repeat', () => {
    const chapter = firstChapter(makePlan());
    const plan = withChapter(makePlan(), 0, { itemIds: [...chapter.itemIds, 'ch1-p1'] });

    expect(planIssues(plan)).toEqual(['chapter itemIds must be unique']);
  });

  // prd 2.3
  it('rejects the plan when chapter videoIds repeat', () => {
    const plan = withChapter(makePlan(), 0, { videoIds: ['ch1-v1', 'ch1-v1'] });

    expect(planIssues(plan)).toEqual(['chapter videoIds must be unique']);
  });

  // prd 2.3
  it('rejects a chapter when an id is both a photo and a video', () => {
    const plan = withChapter(makePlan(), 0, { videoIds: ['ch1-p2'] });

    expect(planIssues(plan)).toEqual(['chapter videoIds must not repeat itemIds']);
  });

  // prd 2.3
  it('rejects a chapter when it has no kept photos or videos', () => {
    const plan = withChapter(makePlan(), 0, { itemIds: [], videoIds: [], carousel: null });

    expect(planIssues(plan)).toEqual(['chapter must contain a kept item']);
  });

  // prd 2.3, prd 3.10
  it('rejects a place when both name and country are null', () => {
    const plan = withChapter(makePlan(), 0, { place: { name: null, country: null } });

    expect(planIssues(plan)).toEqual(['place needs a name or a country']);
  });

  // prd 2.3, prd 3.10
  it('rejects a place when the country is an empty string', () => {
    const plan = withChapter(makePlan(), 0, { place: { name: 'Tbilisi', country: '' } });

    expect(planIssueKeys(plan)).toEqual(['chapters.0.place.country: too_small']);
  });
});

describe('tripPlanSchema — excluded and undated', () => {
  // prd 2.3
  it('rejects the plan when an item is both kept and excluded', () => {
    const plan = makePlan({ excluded: [makeExcluded('ch2-p3', 'dark')] });

    expect(planIssues(plan)).toEqual(['an item cannot be both kept and excluded']);
  });

  // prd 2.3
  it('rejects the plan when an item is excluded twice', () => {
    const plan = makePlan({ excluded: [makeExcluded('x1', 'dark'), makeExcluded('x1', 'blurry')] });

    expect(planIssues(plan)).toEqual(['excluded itemIds must be unique']);
  });

  // prd 2.3
  it('rejects the plan when undated itemIds repeat', () => {
    expect(planIssues(makePlan({ undated: ['x1', 'x1'] }))).toEqual([
      'undated itemIds must be unique',
    ]);
  });

  // prd 2.3, prd 3.4.4
  it('rejects an excluded item when a duplicate reason lacks duplicateOf', () => {
    const plan = makePlan({ excluded: [makeExcluded('x1', 'near_duplicate')] });

    expect(planIssueKeys(plan)).toEqual(['excluded.0.duplicateOf: invalid_type']);
  });

  // prd 2.3
  it('rejects an excluded item when a non-duplicate reason carries duplicateOf', () => {
    const plan = makePlan({ excluded: [makeExcluded('x1', 'blurry', 'ch1-p1')] });

    expect(planIssueKeys(plan)).toEqual(['excluded.0: unrecognized_keys']);
  });

  // prd 2.3
  it('rejects an excluded item when it is a duplicate of itself', () => {
    const plan = makePlan({ excluded: [makeExcluded('x1', 'exact_duplicate', 'x1')] });

    expect(planIssues(plan)).toEqual(['an item cannot be a duplicate of itself']);
  });

  // prd 2.3
  it('rejects an excluded item when the reason is unknown', () => {
    const plan = { ...makePlan(), excluded: [{ itemId: 'x1', reason: 'ugly' }] };

    expect(planIssueKeys(plan)).toEqual(['excluded.0.reason: invalid_union']);
  });
});

describe('tripPlanSchema — slide framing and color', () => {
  // prd 2.3, prd 3.8.5
  it('rejects a fit slide when its crop is not the full frame', () => {
    const plan = withSingleSlide({ ...makeSlide('ch1-p1'), mode: 'fit' });

    expect(planIssues(plan)).toEqual(['fit slide crop must be the full frame']);
  });

  // prd 2.3
  it('rejects a crop when it leaves the frame horizontally', () => {
    const plan = withSingleSlide(makeSlide('ch1-p1', { crop: { x: 0.5, y: 0, w: 0.6, h: 1 } }));

    expect(planIssues(plan)).toEqual(['rect must fit horizontally: x + w <= 1']);
  });

  // prd 2.3
  it('rejects a crop when it leaves the frame vertically', () => {
    const plan = withSingleSlide(makeSlide('ch1-p1', { crop: { x: 0, y: 0.2, w: 0.5, h: 0.9 } }));

    expect(planIssues(plan)).toEqual(['rect must fit vertically: y + h <= 1']);
  });

  // prd 2.3: RECT_EPSILON absorbs float rounding (0.07 + (0.93 + (0.1 + 0.2 - 0.3)) > 1)
  it('accepts a crop when x + w exceeds 1 only by float rounding', () => {
    const w = 0.93 + (0.1 + 0.2 - 0.3);
    const plan = withSingleSlide(makeSlide('ch1-p1', { crop: { x: 0.07, y: 0, w, h: 1 } }));

    expect(0.07 + w).toBeGreaterThan(1);
    expect(planIssueKeys(plan)).toEqual([]);
  });

  // prd 2.3
  it('rejects a crop when x + w exceeds 1 by more than RECT_EPSILON', () => {
    const w = 0.93 + 2 * RECT_EPSILON;
    const plan = withSingleSlide(makeSlide('ch1-p1', { crop: { x: 0.07, y: 0, w, h: 1 } }));

    expect(planIssues(plan)).toEqual(['rect must fit horizontally: x + w <= 1']);
  });

  // prd 2.3
  it('rejects a crop when its width is zero', () => {
    const plan = withSingleSlide(makeSlide('ch1-p1', { crop: { x: 0, y: 0, w: 0, h: 1 } }));

    expect(planIssueKeys(plan)).toEqual(['chapters.0.carousel.slides.0.crop.w: too_small']);
  });

  // prd 3.20.2: WB gains clamped to [0.85, 1.15]
  it.each([
    [[1, 1.16, 1], `${SLIDE_COLOR}.wbGain.1: too_big`],
    [[0.84, 1, 1], `${SLIDE_COLOR}.wbGain.0: too_small`],
  ] as const)('rejects a slide when wbGain is %j', (wbGain, key) => {
    const plan = withSingleSlide(makeSlide('ch1-p1', { color: { ...IDENTITY_COLOR, wbGain } }));

    expect(planIssueKeys(plan)).toEqual([key]);
  });

  // prd 3.20.2, prd 3.20.3: every v2 parameter is bounded by its clamp
  it.each([
    ['black', -0.01, 'too_small'],
    ['black', 0.081, 'too_big'],
    ['white', 0.84, 'too_small'],
    ['white', 1.01, 'too_big'],
    ['gamma', 0.69, 'too_small'],
    ['gamma', 1.41, 'too_big'],
    ['shadows', -0.01, 'too_small'],
    ['shadows', 0.51, 'too_big'],
    ['highlights', 0.51, 'too_big'],
    ['contrast', 0.36, 'too_big'],
    ['pivot', 1.01, 'too_big'],
    ['vibrance', 0.31, 'too_big'],
  ] as const)('rejects a slide when %s is %s', (field, value, code) => {
    const color = { ...IDENTITY_COLOR, [field]: value };
    const plan = withSingleSlide(makeSlide('ch1-p1', { color }));

    expect(planIssueKeys(plan)).toEqual([`${SLIDE_COLOR}.${field}: ${code}`]);
  });

  // prd 3.20.2
  it('accepts a slide when every parameter sits on its PRD bound', () => {
    const color = {
      wbGain: [0.85, 1.15, 1] as const,
      black: 0.08,
      white: 0.85,
      gamma: 1.4,
      shadows: 0.5,
      highlights: 0.5,
      contrast: 0.35,
      pivot: 1,
      vibrance: 0.3,
    };
    const plan = withSingleSlide(makeSlide('ch1-p1', { color }));

    expect(planIssueKeys(plan)).toEqual([]);
  });

  // prd 3.20.2: exposureGain was removed; a v1 color misses the v2 parameters
  it('rejects a v1 color without the v2 parameters', () => {
    const color = { wbGain: [1, 1, 1], exposureGain: 1 } as unknown as typeof IDENTITY_COLOR;
    const plan = withSingleSlide(makeSlide('ch1-p1', { color }));

    expect(planIssueKeys(plan)).toContain(`${SLIDE_COLOR}.gamma: invalid_type`);
  });
});

describe('parseTripPlan', () => {
  // prd 2.3
  it('returns the plan when it is valid', () => {
    const plan = makePlan();

    expect(parseTripPlan(plan)).toEqual(plan);
  });

  // prd §4 E_INTERNAL
  it('throws AppError E_INTERNAL with the zod error as cause when the plan is invalid', () => {
    const invalid = makePlan({ undated: ['x1', 'x1'] });

    let caught: unknown;
    try {
      parseTripPlan(invalid);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AppError);
    const appError = caught as AppError;
    expect(appError.code).toBe('E_INTERNAL');
    expect(appError.severity).toBe('blocking');
    expect(appError.cause).toBeInstanceOf(z.ZodError);
    expect(appError.details).toEqual({
      contract: 'TripPlan',
      issueCount: 1,
      firstIssue: 'undated.1: undated itemIds must be unique',
    });
  });

  // prd §4 E_INTERNAL
  it('throws AppError E_INTERNAL when the input is not an object', () => {
    expect(() => parseTripPlan('plan')).toThrow(expect.objectContaining({ code: 'E_INTERNAL' }));
  });
});

describe('safeParseTripPlan', () => {
  // prd 2.3
  it('returns ok with the plan when it is valid', () => {
    const plan = makePlan();

    expect(safeParseTripPlan(plan)).toEqual({ ok: true, value: plan });
  });

  // prd §4 E_INTERNAL
  it('returns an E_INTERNAL error when the plan is invalid', () => {
    const result = safeParseTripPlan({});

    expect(result.ok ? null : result.error.code).toBe('E_INTERNAL');
  });
});

describe('planOverridesSchema', () => {
  // prd 2.3
  it('accepts overrides when they are empty', () => {
    expect(overrideIssues(EMPTY_PLAN_OVERRIDES)).toEqual([]);
  });

  // prd 2.3, prd 3.11.2
  it('accepts every carousel edit when keyed by a chapter id and by "summary"', () => {
    const overrides = makeOverrides({
      carousels: {
        'chapter-1': {
          slideOrder: ['b', 'a', 'c'],
          removed: ['d'],
          added: ['g'],
          replaced: { e: 'f' },
          coverId: 'b',
          modes: { a: 'fit', b: 'crop' },
          title: 'Old town',
          excludedFromExport: false,
        },
        summary: { excludedFromExport: true, title: 'Best of' },
      },
      restored: ['x1'],
    });

    expect(overrideIssues(overrides)).toEqual([]);
  });

  // prd 3.22.7.4: the trip name typed in the save-all dialog is persisted with the overrides
  it('accepts a trip name when it is not blank', () => {
    const overrides = makeOverrides({ tripName: 'Турция, май' });

    expect(parsePlanOverrides(overrides).tripName).toBe('Турция, май');
  });

  // prd 3.22.7.4
  it('rejects a trip name when it is blank', () => {
    const overrides = makeOverrides({ tripName: '   ' });

    expect(issueKeys(planOverridesSchema, overrides)).toEqual(['tripName: too_small']);
  });

  // prd 2.3
  it('rejects overrides when version is missing', () => {
    const overrides = { carousels: {}, restored: [], clearedSuspects: [], confirmedSuspects: [] };

    expect(issueKeys(planOverridesSchema, overrides)).toEqual(['version: invalid_value']);
  });

  // prd 2.3
  it('rejects overrides when slideOrder repeats an id', () => {
    const overrides = makeOverrides({ carousels: { summary: { slideOrder: ['a', 'a'] } } });

    expect(overrideIssues(overrides)).toEqual(['slideOrder ids must be unique']);
  });

  // prd 2.3
  it('rejects overrides when removed repeats an id', () => {
    const overrides = makeOverrides({ carousels: { 'chapter-1': { removed: ['a', 'a'] } } });

    expect(overrideIssues(overrides)).toEqual(['removed ids must be unique']);
  });

  // prd 3.19.1: overrides persisted before `added` existed
  it('accepts a carousel override when it has no added field', () => {
    const overrides = {
      version: 1,
      carousels: { 'chapter-1': { removed: ['a'], replaced: { b: 'c' }, title: 'Old town' } },
      restored: [],
      clearedSuspects: [],
      confirmedSuspects: [],
    };

    expect(parsePlanOverrides(overrides).carousels['chapter-1']?.added).toBeUndefined();
  });

  // prd 3.19.1
  it('rejects overrides when added repeats an id', () => {
    const overrides = makeOverrides({ carousels: { 'chapter-1': { added: ['a', 'b', 'a'] } } });

    expect(issueKeys(planOverridesSchema, overrides)).toEqual([
      'carousels.chapter-1.added.2: custom',
    ]);
    expect(overrideIssues(overrides)).toEqual(['added ids must be unique']);
  });

  // prd 3.19.1
  it('rejects overrides when an added id is also removed', () => {
    const overrides = makeOverrides({
      carousels: { summary: { removed: ['a'], added: ['b', 'a'] } },
    });

    expect(issueKeys(planOverridesSchema, overrides)).toEqual([
      'carousels.summary.added.1: custom',
    ]);
    expect(overrideIssues(overrides)).toEqual(['added id must not be removed']);
  });

  // prd 3.19.1
  it('rejects overrides when an added id is a replaced target', () => {
    const overrides = makeOverrides({
      carousels: { 'chapter-1': { replaced: { a: 'b' }, added: ['b'] } },
    });

    expect(overrideIssues(overrides)).toEqual(['added id must not be a replaced target']);
  });

  // prd 3.19.1: only replaced targets (values) are forbidden, not the replaced slides (keys)
  it('accepts overrides when an added id is a replaced source', () => {
    const overrides = makeOverrides({
      carousels: { 'chapter-1': { replaced: { a: 'b' }, added: ['a'] } },
    });

    expect(overrideIssues(overrides)).toEqual([]);
  });

  // prd 2.3
  it('rejects overrides when an item replaces itself', () => {
    const overrides = makeOverrides({ carousels: { 'chapter-1': { replaced: { a: 'a' } } } });

    expect(overrideIssues(overrides)).toEqual(['an item cannot replace itself']);
  });

  // prd 2.3
  it('rejects overrides when a slide mode is unknown', () => {
    const overrides = {
      version: 1,
      carousels: { 'chapter-1': { modes: { a: 'zoom' } } },
      restored: [],
      clearedSuspects: [],
      confirmedSuspects: [],
    };

    expect(issueKeys(planOverridesSchema, overrides)).toEqual([
      'carousels.chapter-1.modes.a: invalid_value',
    ]);
  });

  // prd 2.3
  it('rejects overrides when the title is empty', () => {
    const overrides = makeOverrides({ carousels: { 'chapter-1': { title: '' } } });

    expect(issueKeys(planOverridesSchema, overrides)).toEqual([
      'carousels.chapter-1.title: too_small',
    ]);
  });

  // prd 3.11.3
  it('rejects overrides when restored repeats an id', () => {
    const overrides = makeOverrides({ restored: ['x1', 'x1'] });

    expect(overrideIssues(overrides)).toEqual(['restored ids must be unique']);
  });
});

describe('parsePlanOverrides', () => {
  // prd 2.3
  it('returns the overrides when they are valid', () => {
    expect(parsePlanOverrides(EMPTY_PLAN_OVERRIDES)).toEqual(EMPTY_PLAN_OVERRIDES);
  });

  // prd §4 E_INTERNAL
  it('throws AppError E_INTERNAL when the overrides are invalid', () => {
    expect(() => parsePlanOverrides({ version: 2 })).toThrow(
      expect.objectContaining({ code: 'E_INTERNAL' }),
    );
  });

  // prd §4 E_INTERNAL
  it('returns an E_INTERNAL error from the safe variant when the overrides are invalid', () => {
    const result = safeParsePlanOverrides(null);

    expect(result.ok ? null : result.error.code).toBe('E_INTERNAL');
  });
});

describe('tripPlanSchema — suspects', () => {
  // prd 2.3, prd 3.3.6
  it('accepts a suspect when it is a kept photo outside every carousel', () => {
    const plan = withChapter(makePlan(), 0, {
      carousel: makeCarousel(['ch1-p1', 'ch1-p2', 'ch1-p3']),
    });

    expect(planIssues({ ...plan, suspects: [{ itemId: 'ch1-p4', reason: 'document' }] })).toEqual(
      [],
    );
  });

  // prd 3.7.0, prd 3.7b.3
  it('rejects a suspect when it is a carousel slide or not a kept photo', () => {
    const plan = makePlan({
      suspects: [
        { itemId: 'ch1-p1', reason: 'document' },
        { itemId: 'x1', reason: 'document' },
      ],
    });

    expect(planIssues(plan)).toEqual([
      'suspect must be a kept photo of some chapter',
      'a suspect must not be a carousel slide',
    ]);
  });

  // prd 2.3
  it('rejects the plan when a suspect repeats', () => {
    const suspect = { itemId: 'ch1-p1', reason: 'document' } as const;
    const plan = withChapter(makePlan(), 0, { carousel: makeCarousel(['ch1-p2']) });

    expect(planIssues({ ...plan, suspects: [suspect, suspect] })).toEqual([
      'suspect itemIds must be unique',
    ]);
  });
});

describe('planOverridesSchema — suspects', () => {
  // prd 3.11.6
  it('rejects overrides when a suspect is both cleared and confirmed', () => {
    const overrides = makeOverrides({ clearedSuspects: ['a'], confirmedSuspects: ['a'] });

    expect(overrideIssues(overrides)).toEqual(['a suspect cannot be both cleared and confirmed']);
  });

  // prd 3.11.6
  it('rejects overrides when cleared or confirmed suspects repeat', () => {
    const overrides = makeOverrides({ clearedSuspects: ['a', 'a'], confirmedSuspects: ['b', 'b'] });

    expect(overrideIssues(overrides)).toEqual([
      'clearedSuspects ids must be unique',
      'confirmedSuspects ids must be unique',
    ]);
  });
});

describe('planOverridesSchema — enhance', () => {
  // prd 3.20.5
  it('accepts overrides when every enhance field is set', () => {
    const overrides = makeOverrides({
      enhance: {
        enabled: false,
        strength: 0.7,
        carousels: { summary: true, 'chapter-1': false },
        items: { a: true },
      },
    });

    expect(overrideIssues(overrides)).toEqual([]);
  });

  // prd 3.20.5: optional, overrides version stays 1
  it('accepts overrides when enhance is absent or empty', () => {
    expect(parsePlanOverrides(EMPTY_PLAN_OVERRIDES).enhance).toBeUndefined();
    expect(overrideIssues(makeOverrides({ enhance: {} }))).toEqual([]);
  });

  // prd 3.20.5: strength 0..1 in steps of 0.1 (float tolerance)
  it.each([0, 0.1, 0.1 + 0.2, 1])('accepts strength %s', (strength) => {
    expect(overrideIssues(makeOverrides({ enhance: { strength } }))).toEqual([]);
  });

  // prd 3.20.5
  it.each([
    [-0.1, 'enhance.strength: too_small'],
    [1.1, 'enhance.strength: too_big'],
    [0.25, 'enhance.strength: custom'],
  ])('rejects strength %s', (strength, key) => {
    const overrides = makeOverrides({ enhance: { strength } });

    expect(issueKeys(planOverridesSchema, overrides)).toEqual([key]);
  });

  // prd 3.20.5
  it('rejects overrides when a carousel switch is not a boolean', () => {
    const overrides = { ...makeOverrides(), enhance: { carousels: { summary: 'on' } } };

    expect(issueKeys(planOverridesSchema, overrides)).toEqual([
      'enhance.carousels.summary: invalid_type',
    ]);
  });
});
