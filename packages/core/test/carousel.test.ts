import { describe, expect, it } from 'vitest';

import {
  CAROUSEL_MIN_SLIDES,
  type CarouselCandidate,
  CHAPTER_FLOOR_PERCENTILE,
  COVER_WEIGHT_AESTHETIC,
  COVER_WEIGHT_QUALITY,
  coverScore,
  ensurePeople,
  kindFactor,
  mmrSelect,
  mmrSelectCapped,
  pickCover,
  type Place,
  rankAlternates,
  selectChapterCarousel,
  selectSummaryCarousel,
  similarity,
  SLIDE_MAX_HAMMING,
  SLIDE_MAX_SIMILARITY,
  strengthFloor,
  type SubjectKind,
  SUMMARY_ALTERNATES_MAX,
  SUMMARY_FLOOR_PERCENTILE,
  type SummaryCandidate,
  summaryAlternates,
  summaryEligible,
  summaryPlaces,
  summaryTitle,
  tooSimilarSlides,
} from '../src/index';
import { embeddingWithCosine, unitVector } from './factories';

/** Candidate `order` (capture position) with no similarity to anything unless given. */
function cand(order: number, overrides: Partial<CarouselCandidate> = {}): CarouselCandidate {
  return {
    id: `p${order}`,
    order,
    quality: 0.5,
    aesthetic: null,
    embedding: null,
    dHash: null,
    hist: null,
    tieRank: order,
    kind: null,
    kindFactor: 1,
    ...overrides,
  };
}

function inChapter(
  chapterIndex: number,
  order: number,
  overrides: Partial<CarouselCandidate> = {},
): SummaryCandidate {
  return { ...cand(order, overrides), chapterIndex };
}

/** Kind fields of a candidate (prd 3.15.3). */
function kind(k: SubjectKind): Pick<CarouselCandidate, 'kind' | 'kindFactor'> {
  return { kind: k, kindFactor: kindFactor(k) };
}

function countKind(list: ReadonlyArray<CarouselCandidate>, k: SubjectKind): number {
  return list.filter((c) => c.kind === k).length;
}

function ids(list: ReadonlyArray<{ readonly id: string }>): string[] {
  return list.map((c) => c.id);
}

const city = (name: string): Place => ({ name, country: 'Турция' });
const countryOnly = (country: string): Place => ({ name: null, country });

describe('coverScore', () => {
  // prd 3.7.2, prd 3.15.4
  it('uses the weights 0.35 for aesthetic and 0.65 for quality', () => {
    expect([COVER_WEIGHT_AESTHETIC, COVER_WEIGHT_QUALITY]).toEqual([0.35, 0.65]);
  });

  // prd 3.7.2, prd 3.15.4
  it('weighs aestheticNorm 0.35 and quality 0.65 when aesthetic is known', () => {
    expect(coverScore({ aesthetic: 0.4, quality: 0.8 })).toBeCloseTo(0.35 * 0.4 + 0.65 * 0.8, 12);
  });

  // prd 3.7.2
  it('equals quality when aesthetic is missing', () => {
    expect(coverScore({ aesthetic: null, quality: 0.3 })).toBe(0.3);
  });

  // prd 3.15.3
  it('multiplies the score by the kind factor', () => {
    expect(coverScore({ aesthetic: 1, quality: 0, kindFactor: 0.75 })).toBeCloseTo(0.35 * 0.75, 12);
    expect(coverScore({ aesthetic: null, quality: 0.5, kindFactor: 0.6 })).toBeCloseTo(0.3);
  });
});

describe('pickCover', () => {
  // prd 3.15.3: a food cover must beat the others by more than 1 / 0.75
  it('prefers a city photo over a better food photo within the food factor', () => {
    const food = cand(0, { quality: 0.9, ...kind('food') }); // 0.675
    const city = cand(1, { quality: 0.7, ...kind('city') });

    expect(pickCover([food, city])?.id).toBe('p1');
  });

  // prd 3.15.3
  it('keeps a food cover that beats the others by more than 1 / 0.75', () => {
    const food = cand(0, { quality: 1, ...kind('food') }); // 0.75
    const city = cand(1, { quality: 0.7, ...kind('city') });

    expect(pickCover([food, city])?.id).toBe('p0');
  });
});

describe('similarity', () => {
  // prd 3.7.3
  it('is the embedding cosine when both embeddings exist', () => {
    const a = cand(0, { embedding: unitVector(0) });
    const b = cand(1, { embedding: embeddingWithCosine(unitVector(0), 0.7) });

    expect(similarity(a, b)).toBeCloseTo(0.7);
  });

  // prd 3.7.3
  it('falls back to 1 − hamming/64 when an embedding is missing', () => {
    const a = cand(0, { dHash: 0n, embedding: unitVector(0) });
    const b = cand(1, { dHash: 0xffffn });

    expect(similarity(a, b)).toBe(1 - 16 / 64);
  });

  it('is neutral when there is nothing to compare', () => {
    expect(similarity(cand(0), cand(1))).toBe(0.5);
  });
});

describe('strengthFloor', () => {
  // prd 3.16.5
  it('uses P50 for chapters, P90 for the summary and 3 slides minimum', () => {
    expect([CHAPTER_FLOOR_PERCENTILE, SUMMARY_FLOOR_PERCENTILE, CAROUSEL_MIN_SLIDES]).toEqual([
      0.5, 0.9, 3,
    ]);
  });

  // prd 3.16.5: nearest rank sorted[min(n − 1, floor(p · n))]
  it('returns the nearest-rank percentile of unsorted strengths', () => {
    const strengths = [0.7, 0.1, 1, 0.4, 0.9, 0.2, 0.6, 0.3, 0.8, 0.5];

    expect(strengthFloor(strengths, 0.5)).toBe(0.6); // sorted[5]
    expect(strengthFloor(strengths, 0.9)).toBe(1); // sorted[9]
    expect(strengthFloor([0.1, 0.2, 0.3], 0.5)).toBe(0.2); // sorted[1]
  });

  // prd 3.16.5
  it('returns null when there are no strengths', () => {
    expect(strengthFloor([], 0.5)).toBeNull();
  });

  // prd 3.16.5
  it('returns the only strength when there is one', () => {
    expect(strengthFloor([0.42], 0.9)).toBe(0.42);
  });

  // prd 3.16.5: p · n = n clamps to the last rank
  it('clamps p = 1 to the maximum', () => {
    expect(strengthFloor([0.3, 0.1], 1)).toBe(0.3);
  });

  // prd 3.16.5
  it('returns the tied value when strengths tie at the rank', () => {
    expect(strengthFloor([0.5, 0.5, 0.5, 0.2], 0.5)).toBe(0.5);
  });
});

describe('selectChapterCarousel — quality floor (prd 3.16.5)', () => {
  // prd 3.16.5
  it('never takes a candidate below the floor', () => {
    const pool = [0.9, 0.8, 0.7, 0.4, 0.3].map((q, i) => cand(i, { quality: q }));

    const slides = selectChapterCarousel(pool, 10, 0.7);

    expect(ids(slides)).toEqual(['p0', 'p1', 'p2']);
  });

  // prd 3.16.5: carouselSize is a maximum
  it('returns as many slides as eligible candidates when carouselSize is larger', () => {
    const strong = Array.from({ length: 6 }, (_, i) => cand(i, { quality: 0.9 - i * 0.01 }));
    const weak = Array.from({ length: 4 }, (_, i) => cand(10 + i, { quality: 0.2 }));

    expect(selectChapterCarousel([...strong, ...weak], 10, 0.5)).toHaveLength(6);
  });

  // prd 3.16.5, prd 3.15.3
  it('never swaps in a people photo below the floor', () => {
    const cover = cand(0, { quality: 0.9, ...kind('landscape') });
    const city = [0.8, 0.79, 0.78].map((q, i) => cand(1 + i, { quality: q }));
    const people = [
      cand(6, { quality: 0.3, ...kind('people') }),
      cand(7, { quality: 0.2, ...kind('people') }),
    ];

    const slides = selectChapterCarousel([cover, ...city, ...people], 4, 0.5);

    expect(ids(slides)).toEqual(['p0', 'p1', 'p2', 'p3']);
  });

  // prd 3.16.5, prd 3.15.3: the people pool counts eligible candidates only
  it('applies the people minimum to eligible people photos', () => {
    const cover = cand(0, { quality: 0.9, ...kind('landscape') });
    const city = [0.8, 0.79, 0.78].map((q, i) => cand(1 + i, { quality: q }));
    const people = [
      cand(6, { quality: 0.6, ...kind('people') }),
      cand(7, { quality: 0.55, ...kind('people') }),
      cand(8, { quality: 0.2, ...kind('people') }),
    ];

    const slides = selectChapterCarousel([cover, ...city, ...people], 4, 0.5);

    expect(ids(slides)).toEqual(['p0', 'p6', 'p1', 'p7']);
  });

  // prd 3.16.5
  it('returns no slides when no candidate reaches the floor', () => {
    expect(selectChapterCarousel([cand(0, { quality: 0.2 })], 10, 0.5)).toEqual([]);
  });
});

describe('selectChapterCarousel', () => {
  // prd 3.7.2
  it('picks the cover by cover score over raw quality', () => {
    const slides = selectChapterCarousel(
      [cand(0, { quality: 0.6, aesthetic: 0.1 }), cand(1, { quality: 0.5, aesthetic: 0.9 })],
      3,
    );

    expect(slides[0]?.id).toBe('p1');
  });

  // prd 3.7.2
  it('picks the earliest cover when cover scores tie', () => {
    const slides = selectChapterCarousel([cand(2), cand(1), cand(3)], 3);

    expect(slides[0]?.id).toBe('p1');
  });

  // prd 3.7.1
  it('caps the carousel at the candidate count when it is below carouselSize', () => {
    expect(selectChapterCarousel([cand(0), cand(1)], 10)).toHaveLength(2);
    expect(selectChapterCarousel([], 10)).toEqual([]);
  });

  // prd 3.7.3
  it('prefers a dissimilar photo over a better near-copy of the cover', () => {
    const cover = cand(0, { quality: 1, embedding: unitVector(0) });
    const copy = cand(1, { quality: 0.9, embedding: embeddingWithCosine(unitVector(0), 0.99) });
    const other = cand(2, { quality: 0.5, embedding: unitVector(3) });

    expect(ids(selectChapterCarousel([cover, copy, other], 2))).toEqual(['p0', 'p2']);
  });

  // prd 3.16.6
  it('orders the slides strongest first instead of chronologically', () => {
    const pool = [0.9, 0.5, 0.6, 0.8].map((q, i) => cand(i, { quality: q }));

    const slides = selectChapterCarousel(pool, 4);

    expect(ids(slides)).toEqual(['p0', 'p3', 'p2', 'p1']);
  });

  // prd 3.15.3: chapter food cap ceil(N / 4)
  it('takes at most ceil(N / 4) food slides when others are available', () => {
    const food = Array.from({ length: 8 }, (_, i) => cand(i, { quality: 0.9, ...kind('food') }));
    const city = Array.from({ length: 8 }, (_, i) => cand(10 + i, { quality: 0.3 }));

    const slides = selectChapterCarousel([...food, ...city], 8);

    expect(slides).toHaveLength(8);
    expect(countKind(slides, 'food')).toBe(2);
  });

  // prd 3.15.3: chapter utility cap 1
  it('takes at most 1 utility slide when others are available', () => {
    const utility = Array.from({ length: 5 }, (_, i) =>
      cand(i, { quality: 0.9, ...kind('utility') }),
    );
    const city = Array.from({ length: 5 }, (_, i) => cand(10 + i, { quality: 0.2 }));

    const slides = selectChapterCarousel([...utility, ...city], 5);

    expect(countKind(slides, 'utility')).toBe(1);
    expect(slides).toHaveLength(5);
  });

  // prd 3.15.3: fallback when only over-cap candidates remain
  it('fills the carousel with food when nothing else is left', () => {
    const food = Array.from({ length: 4 }, (_, i) => cand(i, kind('food')));

    const slides = selectChapterCarousel([...food, cand(9)], 5);

    expect(slides).toHaveLength(5);
  });

  // prd 3.15.3: chapter people minimum 2
  it('swaps the weakest non-people slides for people when the chapter has ≥ 2 people', () => {
    const cover = cand(0, { quality: 0.9, ...kind('landscape') });
    const city = [0.8, 0.79, 0.78, 0.77, 0.76].map((q, i) => cand(1 + i, { quality: q }));
    const people = [
      cand(6, { quality: 0.3, ...kind('people') }),
      cand(7, { quality: 0.2, ...kind('people') }),
    ];

    const slides = selectChapterCarousel([cover, ...city, ...people], 4);

    expect(ids(slides)).toEqual(['p0', 'p6', 'p1', 'p7']);
  });

  // prd 3.15.3
  it('does not force people when the chapter has only 1 people candidate', () => {
    const cover = cand(0, { quality: 0.9 });
    const city = [0.8, 0.79, 0.78].map((q, i) => cand(1 + i, { quality: q }));
    const person = cand(6, { quality: 0.3, ...kind('people') });

    expect(ids(selectChapterCarousel([cover, ...city, person], 4))).toEqual([
      'p0',
      'p1',
      'p2',
      'p3',
    ]);
  });
});

describe('mmrSelect', () => {
  it('shifts from quality to novelty at picks four and seven', () => {
    const axis = unitVector(0, 8);
    const seed = cand(0, { embedding: axis });
    const pool = [
      cand(1, { quality: 0.95, embedding: embeddingWithCosine(axis, 0.8) }),
      cand(2, { quality: 0.78, embedding: embeddingWithCosine(axis, 0.3) }),
      cand(3, { quality: 0.62, embedding: unitVector(1, 8) }),
    ];
    const pick = (n: number) =>
      mmrSelect(
        Array.from({ length: n }, () => seed),
        pool,
        1,
      )[0]?.id;
    expect([2, 3, 5, 6].map(pick)).toEqual(['p1', 'p2', 'p2', 'p3']);
  });

  // prd 2.1 (seed tie-breaks), prd 3.7.3
  it('breaks exact score ties by the seeded tieRank', () => {
    const pool = [cand(1, { tieRank: 5 }), cand(2, { tieRank: 3 })];

    expect(ids(mmrSelect([cand(0)], pool, 1))).toEqual(['p2']);
  });

  it('stops when no candidate passes canTake', () => {
    expect(mmrSelect([cand(0)], [cand(1), cand(2)], 2, () => false)).toEqual([]);
  });

  // prd 3.15.3: MMR quality term = quality · kindFactor
  it('weighs quality by the kind factor', () => {
    const pool = [cand(1, { quality: 0.9, ...kind('food') }), cand(2, { quality: 0.7 })];

    expect(ids(mmrSelect([cand(0)], pool, 1))).toEqual(['p2']);
  });
});

describe('mmrSelectCapped', () => {
  // prd 3.15.3: the seed counts toward the caps
  it('skips over-cap kinds while others are takeable', () => {
    const pool = [cand(1, { quality: 0.9, ...kind('food') }), cand(2, { quality: 0.1 })];

    const picked = mmrSelectCapped([cand(0, kind('food'))], pool, 1, { food: 1 });

    expect(ids(picked)).toEqual(['p2']);
  });

  // prd 3.15.3: fallback ignores the kind caps but keeps canTake
  it('fills with over-cap candidates when the result would be short', () => {
    const pool = [cand(1, kind('food')), cand(2, kind('food')), cand(3, kind('food'))];

    const picked = mmrSelectCapped([cand(0)], pool, 3, { food: 1 }, (c) => c.id !== 'p3');

    expect(ids(picked).sort()).toEqual(['p1', 'p2']);
  });
});

describe('ensurePeople', () => {
  // prd 3.15.3
  it('uses the best people candidate even when canTake blocks every one', () => {
    const cover = cand(0, { quality: 0.9 });
    const rest = [cand(1, { quality: 0.5 })];
    const people = [cand(2, { quality: 0.2, ...kind('people') })];

    const out = ensurePeople(cover, rest, [cover, ...rest, ...people], 1, () => false);

    expect(ids(out)).toEqual(['p2']);
  });

  // prd 3.15.3: the cover is never swapped out
  it('stops when only the cover is left to swap', () => {
    const cover = cand(0, { quality: 0.9 });
    const people = cand(1, { quality: 0.2, ...kind('people') });

    expect(ensurePeople(cover, [], [cover, people], 2)).toEqual([]);
  });
});

describe('tooSimilarSlides', () => {
  // prd 3.16.2
  it('uses the initial thresholds cosine 0.88 and hamming 12', () => {
    expect([SLIDE_MAX_SIMILARITY, SLIDE_MAX_HAMMING]).toEqual([0.88, 12]);
  });

  // prd 3.16.2
  it('is true when the embedding cosine is at or above SLIDE_MAX_SIMILARITY', () => {
    const a = cand(0, { embedding: unitVector(0) });
    const b = cand(1, { embedding: embeddingWithCosine(unitVector(0), 0.881) });

    expect(tooSimilarSlides(a, b)).toBe(true);
  });

  // prd 3.16.2
  it('is false when the embedding cosine is just below SLIDE_MAX_SIMILARITY', () => {
    const a = cand(0, { embedding: unitVector(0), dHash: 0n });
    const b = cand(1, { embedding: embeddingWithCosine(unitVector(0), 0.879), dHash: 0n });

    expect(tooSimilarSlides(a, b)).toBe(false);
  });

  // prd 3.16.2: fallback without embeddings
  it('falls back to hamming(dHash) ≤ 12 when an embedding is missing', () => {
    const a = cand(0, { dHash: 0n, embedding: unitVector(0) });

    expect(tooSimilarSlides(a, cand(1, { dHash: 0xfffn }))).toBe(true); // 12 bits
    expect(tooSimilarSlides(a, cand(2, { dHash: 0x1fffn }))).toBe(false); // 13 bits
  });

  // prd 3.16.2
  it('is false when there is nothing to compare', () => {
    expect(tooSimilarSlides(cand(0), cand(1, { dHash: 0n }))).toBe(false);
  });
});

describe('no near-identical slides (prd 3.16.2)', () => {
  /** Near-identical to the cover's `unitVector(0)` (selection has no capture-time window). */
  const nearCover = () => embeddingWithCosine(unitVector(0), 0.9, 7);

  // prd 3.16.2
  it('keeps only one of two near-identical photos in a chapter carousel', () => {
    const cover = cand(0, { quality: 1, embedding: unitVector(0) });
    const copy = cand(5, { quality: 0.95, embedding: nearCover() }); // minutes later
    const others = [cand(1, { quality: 0.3, embedding: unitVector(2) })];

    const slides = selectChapterCarousel([cover, copy, ...others], 3);

    expect(ids(slides)).toEqual(['p0', 'p1']);
  });

  // prd 3.16.2
  it('keeps both photos when their cosine is just below SLIDE_MAX_SIMILARITY', () => {
    const cover = cand(0, { quality: 1, embedding: unitVector(0) });
    const close = cand(1, { quality: 0.9, embedding: embeddingWithCosine(unitVector(0), 0.879) });

    expect(ids(selectChapterCarousel([cover, close], 2))).toEqual(['p0', 'p1']);
  });

  // prd 3.16.2: fallback without embeddings
  it('skips a candidate within hamming 12 of a slide when embeddings are missing', () => {
    const cover = cand(0, { quality: 1, dHash: 0n });
    const copy = cand(1, { quality: 0.9, dHash: 0xfffn });
    const other = cand(2, { quality: 0.2, dHash: 0xffff_ffffn });

    expect(ids(selectChapterCarousel([cover, copy, other], 3))).toEqual(['p0', 'p2']);
  });

  // prd 3.16.2, prd 3.15.3
  it('never swaps in a people photo near-identical to a remaining slide', () => {
    const cover = cand(0, { quality: 0.9, embedding: unitVector(0) });
    const rest = [cand(1, { quality: 0.5, embedding: unitVector(1) })];
    const person = cand(2, { quality: 0.2, embedding: nearCover(), ...kind('people') });

    expect(ids(ensurePeople(cover, rest, [cover, ...rest, person], 1))).toEqual(['p1']);
  });

  // prd 3.16.2, prd 3.15.3: chapter people minimum
  it('takes the next people candidate when the best one is near-identical to a slide', () => {
    const cover = cand(0, { quality: 0.9, embedding: unitVector(0) });
    const city = [0.8, 0.79].map((q, i) =>
      cand(1 + i, { quality: q, embedding: unitVector(1 + i) }),
    );
    const people = [
      cand(6, { quality: 0.4, embedding: nearCover(), ...kind('people') }),
      cand(7, { quality: 0.3, embedding: unitVector(4), ...kind('people') }),
      cand(8, { quality: 0.2, embedding: unitVector(5), ...kind('people') }),
    ];

    const slides = selectChapterCarousel([cover, ...city, ...people], 3);

    expect(ids(slides)).toEqual(['p0', 'p7', 'p8']);
  });

  // prd 3.16.2, prd 3.7b.6
  it('skips a near-identical photo in the summary fill pass', () => {
    const pool = [
      inChapter(0, 0, { quality: 0.9, embedding: unitVector(0) }),
      inChapter(0, 5, { quality: 0.85, embedding: nearCover() }),
      inChapter(1, 10, { quality: 0.5, embedding: unitVector(2) }),
      inChapter(1, 11, { quality: 0.4, embedding: unitVector(3) }),
    ];

    expect(ids(selectSummaryCarousel(pool, 4))).toEqual(['p0', 'p10', 'p11']);
  });

  // prd 3.16.2, prd 3.7b.5
  it('represents a chapter by its best photo that is not near-identical to a slide', () => {
    const pool = [
      inChapter(0, 0, { quality: 0.9, embedding: unitVector(0) }),
      inChapter(1, 10, { quality: 0.8, embedding: nearCover() }),
      inChapter(1, 11, { quality: 0.3, embedding: unitVector(3) }),
    ];

    expect(ids(selectSummaryCarousel(pool, 2))).toEqual(['p0', 'p11']);
  });

  // prd 3.16.2, prd 3.15.3: summary people minimum
  it('swaps in a distinct people photo in the summary', () => {
    const pool = [
      inChapter(0, 0, { quality: 0.9, embedding: unitVector(0), ...kind('landscape') }),
      inChapter(0, 1, { quality: 0.8, embedding: unitVector(1) }),
      inChapter(1, 10, { quality: 0.7, embedding: unitVector(2) }),
      inChapter(1, 20, { quality: 0.5, embedding: nearCover(), ...kind('people') }),
      inChapter(1, 21, { quality: 0.4, embedding: unitVector(4), ...kind('people') }),
      inChapter(1, 22, { quality: 0.3, embedding: unitVector(5), ...kind('people') }),
    ];

    expect(ids(selectSummaryCarousel(pool, 3))).toEqual(['p0', 'p21', 'p1']);
  });

  // prd 2.1
  it('returns the same slides for the same inputs', () => {
    const pool = [
      cand(0, { quality: 1, embedding: unitVector(0) }),
      cand(1, { quality: 0.9, embedding: nearCover() }),
      cand(2, { quality: 0.5, embedding: unitVector(2) }),
    ];

    expect(ids(selectChapterCarousel(pool, 3))).toEqual(ids(selectChapterCarousel(pool, 3)));
  });
});

describe('rankAlternates', () => {
  // prd 3.7.5
  it('sorts by quality desc with the earliest first on ties', () => {
    const alternates = [
      cand(3, { quality: 0.4 }),
      cand(2, { quality: 0.8 }),
      cand(1, { quality: 0.4 }),
    ];

    expect(rankAlternates(alternates)).toEqual(['p2', 'p1', 'p3']);
  });
});

describe('selectSummaryCarousel', () => {
  // prd 3.7b.4, prd 3.7b.5
  it('represents every chapter when chapters fit in N − 1', () => {
    const strong = [0, 1, 2, 3].map((i) => inChapter(0, i, { quality: 0.9 - i * 0.01 }));
    const weak = [inChapter(1, 10, { quality: 0.2 }), inChapter(2, 20, { quality: 0.1 })];

    const slides = selectSummaryCarousel([...strong, ...weak], 3);

    expect(ids(slides)).toEqual(['p0', 'p10', 'p20']);
  });

  // prd 3.7b.5
  it('skips the weakest chapters when there are more chapters than N − 1', () => {
    const pool = [0.9, 0.3, 0.7, 0.5].map((q, chapter) =>
      inChapter(chapter, chapter * 10, { quality: q }),
    );

    // chapters by best score: 0 (cover), 2, 3, 1 → chapter 1 (weakest) is skipped
    expect(ids(selectSummaryCarousel(pool, 3))).toEqual(['p0', 'p20', 'p30']);
  });

  // prd 3.7b.6
  it('caps each chapter at ceil(N / chapterCount) + 1 slides', () => {
    const best = Array.from({ length: 10 }, (_, i) => inChapter(0, i, { quality: 0.9 }));
    const poor = Array.from({ length: 10 }, (_, i) => inChapter(1, 100 + i, { quality: 0.1 }));

    const slides = selectSummaryCarousel([...best, ...poor], 4);

    expect(slides.filter((s) => s.chapterIndex === 0)).toHaveLength(3); // ceil(4/2) + 1
    expect(slides).toHaveLength(4);
  });

  // prd 3.7b.2, prd 3.7b.6
  it('returns fewer than N slides when the cap leaves too few candidates', () => {
    const big = Array.from({ length: 10 }, (_, i) => inChapter(0, i));
    const small = [inChapter(1, 100)];

    expect(selectSummaryCarousel([...big, ...small], 10)).toHaveLength(7); // cap 6 + 1
  });

  // prd 3.16.6
  it('orders the slides strongest first instead of chronologically', () => {
    const pool = [
      inChapter(0, 0, { quality: 0.3 }),
      inChapter(0, 1, { quality: 0.4 }),
      inChapter(1, 10, { quality: 0.9 }),
      inChapter(1, 11, { quality: 0.5 }),
    ];

    expect(ids(selectSummaryCarousel(pool, 4))).toEqual(['p10', 'p11', 'p1', 'p0']);
  });
});

describe('selectSummaryCarousel — quality floor (prd 3.16.5)', () => {
  // prd 3.16.5
  it('takes the top 3 by cover score when fewer than 3 candidates reach the floor', () => {
    const pool = [
      inChapter(0, 0, { quality: 0.9 }),
      inChapter(0, 1, { quality: 0.1 }),
      inChapter(1, 10, { quality: 0.8 }),
      inChapter(1, 11, { quality: 0.2 }),
      inChapter(1, 12, { quality: 0.3 }),
    ];

    expect(ids(summaryEligible(pool, 0.85))).toEqual(['p0', 'p10', 'p12']);
    expect(ids(selectSummaryCarousel(pool, 10, 0.85))).toEqual(['p0', 'p10', 'p12']);
  });

  // prd 3.16.5
  it('keeps every candidate at or above the floor as eligible', () => {
    const pool = [0.9, 0.6, 0.5, 0.4].map((q, i) => inChapter(i % 2, i, { quality: q }));

    expect(ids(summaryEligible(pool, 0.5))).toEqual(['p0', 'p1', 'p2']);
    expect(ids(summaryEligible(pool, null))).toEqual(['p0', 'p1', 'p2', 'p3']);
  });

  // prd 3.16.5
  it('never takes a candidate below the floor when enough candidates reach it', () => {
    const pool = [
      ...[0.9, 0.8, 0.3, 0.2].map((q, i) => inChapter(0, i, { quality: q })),
      ...[0.7, 0.6, 0.1].map((q, i) => inChapter(1, 10 + i, { quality: q })),
    ];

    const slides = selectSummaryCarousel(pool, 10, 0.5);

    expect(ids(slides).sort()).toEqual(['p0', 'p1', 'p10', 'p11']);
  });

  // prd 3.16.5, prd 3.7b.5
  it('does not cover a chapter without an eligible photo', () => {
    const pool = [
      ...[0.9, 0.85, 0.8].map((q, i) => inChapter(0, i, { quality: q })),
      inChapter(1, 10, { quality: 0.3 }),
      inChapter(2, 20, { quality: 0.7 }),
    ];

    const slides = selectSummaryCarousel(pool, 3, 0.5);

    expect(slides.filter((s) => s.chapterIndex === 1)).toEqual([]);
    expect(ids(slides)).toEqual(['p0', 'p1', 'p20']);
  });

  // prd 3.16.5: N ≥ 3 — a near-identical P90 set is widened in cover order
  it('widens the eligible set to 3 distinct slides when near-identical photos collapse it', () => {
    const pool = [
      inChapter(0, 0, { quality: 0.9, embedding: unitVector(0) }),
      inChapter(1, 10, { quality: 0.89, embedding: embeddingWithCosine(unitVector(0), 0.95, 7) }),
      inChapter(1, 11, { quality: 0.88, embedding: embeddingWithCosine(unitVector(0), 0.9, 6) }),
      inChapter(0, 1, { quality: 0.6, embedding: unitVector(2) }),
      inChapter(1, 12, { quality: 0.5, embedding: unitVector(3) }),
      inChapter(0, 2, { quality: 0.4, embedding: unitVector(4) }),
    ];

    const slides = selectSummaryCarousel(pool, 10, 0.85);

    expect(ids(slides)).toEqual(['p0', 'p1', 'p12']);
  });

  // prd 3.16.5
  it('does not widen a summary that already has 3 slides', () => {
    const pool = [
      ...[0.9, 0.88].map((q, i) => inChapter(0, i, { quality: q, embedding: unitVector(i) })),
      inChapter(1, 10, { quality: 0.87, embedding: unitVector(2) }),
      inChapter(1, 11, { quality: 0.86, embedding: embeddingWithCosine(unitVector(2), 0.95, 7) }),
      inChapter(1, 12, { quality: 0.5, embedding: unitVector(4) }),
    ];

    const slides = selectSummaryCarousel(pool, 10, 0.85);

    expect(ids(slides)).toEqual(['p0', 'p1', 'p10']);
  });

  // prd 3.16.5, prd 3.15.3: summary quotas inside the eligible set
  it('caps food inside the eligible set', () => {
    const pool = [0, 1].flatMap((ch) => [
      ...[0, 1].map((i) => inChapter(ch, ch * 100 + i, { quality: 1, ...kind('food') })),
      ...[2, 3].map((i) => inChapter(ch, ch * 100 + i, { quality: 0.7 })),
      ...[4, 5].map((i) => inChapter(ch, ch * 100 + i, { quality: 0.1 })),
    ]);

    const slides = selectSummaryCarousel(pool, 4, 0.5);

    expect(slides).toHaveLength(4);
    expect(countKind(slides, 'food')).toBe(1);
    expect(slides.every((s) => s.quality >= 0.5)).toBe(true);
  });

  // prd 3.16.5, prd 3.15.3
  it('never swaps in a people photo below the floor', () => {
    const pool = [
      ...[0.9, 0.85].map((q, i) => inChapter(0, i, { quality: q, ...kind('landscape') })),
      ...[0.8, 0.75].map((q, i) => inChapter(1, 10 + i, { quality: q, ...kind('landscape') })),
      ...[0, 1, 2].map((i) => inChapter(1, 20 + i, { quality: 0.2, ...kind('people') })),
    ];

    const slides = selectSummaryCarousel(pool, 4, 0.5);

    expect(countKind(slides, 'people')).toBe(0);
    expect(slides).toHaveLength(4);
  });
});

describe('selectSummaryCarousel — subject quotas (prd 3.15.3)', () => {
  /** `count` candidates of `k` in `chapter` from capture order `start`. */
  function many(chapter: number, start: number, count: number, k: SubjectKind, quality: number) {
    return Array.from({ length: count }, (_, i) =>
      inChapter(chapter, start + i, { quality, ...kind(k) }),
    );
  }

  // prd 3.15.3 (animal cap: owner decision 2026-12-07)
  it('takes at most 1 food, 1 utility, 1 interior and 1 animal slide from a food-heavy pool', () => {
    const pool = [0, 1].flatMap((ch) => [
      ...many(ch, ch * 100, 4, 'food', 0.9),
      ...many(ch, ch * 100 + 10, 2, 'interior', 0.9),
      ...many(ch, ch * 100 + 20, 2, 'utility', 0.9),
      ...many(ch, ch * 100 + 40, 2, 'animal', 0.9),
      ...many(ch, ch * 100 + 30, 4, 'city', 0.3),
    ]);

    const slides = selectSummaryCarousel(pool, 7);

    expect(slides).toHaveLength(7);
    expect(countKind(slides, 'food')).toBe(1);
    expect(countKind(slides, 'utility')).toBe(1);
    expect(countKind(slides, 'interior')).toBe(1);
    expect(countKind(slides, 'animal')).toBe(1);
  });

  // prd 3.15.3: coverage representative = best candidate that fits the caps
  it('represents a chapter by its best candidate that fits the caps', () => {
    const pool = [
      inChapter(0, 0, { quality: 1, ...kind('food') }),
      inChapter(0, 1, { quality: 0.2 }),
      inChapter(0, 2, { quality: 0.2 }),
      inChapter(1, 10, { quality: 0.95, ...kind('food') }),
      inChapter(1, 11, { quality: 0.5 }),
    ];

    expect(ids(selectSummaryCarousel(pool, 3))).toEqual(['p0', 'p11', 'p1']);
  });

  // prd 3.15.3
  it('skips a chapter in the coverage pass when none of its candidates fits the caps', () => {
    const pool = [
      inChapter(0, 0, { quality: 1, ...kind('food') }),
      ...many(0, 1, 4, 'city', 0.5),
      ...many(1, 10, 3, 'food', 0.95),
    ];

    const slides = selectSummaryCarousel(pool, 3);

    expect(slides.filter((s) => s.chapterIndex === 1)).toEqual([]);
    expect(slides).toHaveLength(3);
  });

  // prd 3.15.3: fallback ignoring kind caps, per-chapter cap kept
  it('fills with food when only food remains', () => {
    const pool = [...many(0, 0, 3, 'food', 0.5), ...many(1, 10, 3, 'food', 0.5)];

    const slides = selectSummaryCarousel(pool, 4);

    expect(slides).toHaveLength(4);
    expect(countKind(slides, 'food')).toBe(4);
  });

  /** Two chapters of strong landscapes with `people` weak people photos in chapter 0. */
  function landscapesAndPeople(people: number) {
    return [
      ...many(0, 0, 6, 'landscape', 0.9),
      ...many(0, 50, people, 'people', 0.2),
      ...many(1, 100, 6, 'landscape', 0.85),
    ];
  }

  // prd 3.15.3: min(4, ceil(N / 3)) people when the pool has ≥ 3 (owner decision 2026-12-07)
  it('swaps in min(4, ceil(N / 3)) people slides when the pool has ≥ 3 people', () => {
    const slides10 = selectSummaryCarousel(landscapesAndPeople(5), 10);
    const slides9 = selectSummaryCarousel(landscapesAndPeople(3), 9);
    const slides5 = selectSummaryCarousel(landscapesAndPeople(3), 5);

    expect(countKind(slides10, 'people')).toBe(4);
    expect(slides10).toHaveLength(10);
    expect(countKind(slides9, 'people')).toBe(3);
    expect(slides9).toHaveLength(9);
    expect(slides9[0]?.id).toBe('p0');
    expect(countKind(slides5, 'people')).toBe(2);
  });

  // prd 3.15.3
  it('does not force people when the pool has fewer than 3 people', () => {
    expect(countKind(selectSummaryCarousel(landscapesAndPeople(2), 9), 'people')).toBe(0);
  });

  // prd 3.15.3: the swapped-out slide is the weakest non-people, non-cover slide
  it('replaces the lowest-cover non-people slide', () => {
    const pool = [
      inChapter(0, 0, { quality: 0.9 }),
      inChapter(0, 1, { quality: 0.4 }),
      inChapter(1, 10, { quality: 0.8 }),
      inChapter(1, 11, { quality: 0.7 }),
      ...many(1, 20, 3, 'people', 0.1),
    ];

    expect(ids(selectSummaryCarousel(pool, 3))).toEqual(['p0', 'p20', 'p10']);
  });
});

describe('summaryAlternates', () => {
  // prd 3.7b.9
  it('returns at most 30 non-slide photos by cover score', () => {
    const kept = Array.from({ length: 40 }, (_, i) => cand(i, { quality: i / 100 }));

    const alternates = summaryAlternates(kept, new Set(['p39']));

    expect(alternates).toHaveLength(SUMMARY_ALTERNATES_MAX);
    expect(alternates[0]).toBe('p38');
    expect(alternates).not.toContain('p39');
  });
});

describe('summaryPlaces / summaryTitle', () => {
  const dates = { fromWallMs: Date.UTC(2024, 4, 12, 9), toWallMs: Date.UTC(2024, 4, 14, 20) };

  // prd 3.7b.8
  it('lists the 3 most frequent places in order of first appearance', () => {
    const places = [
      city('Измир'),
      city('Стамбул'),
      city('Стамбул'),
      city('Анкара'),
      city('Анкара'),
      city('Бодрум'),
      city('Стамбул'),
    ];

    // Измир (1) ties Бодрум (1): Измир appeared first
    expect(summaryPlaces(places)).toEqual(['Измир', 'Стамбул', 'Анкара']);
  });

  // prd 3.7b.8 (T18 decision: counted like chapterPlace)
  it('ignores country-only places when any item resolved to a city', () => {
    const places = [countryOnly('Турция'), countryOnly('Турция'), city('Стамбул')];

    expect(summaryPlaces(places)).toEqual(['Стамбул']);
  });

  // prd 3.7b.8
  it('uses countries when no item resolved to a city', () => {
    expect(summaryPlaces([countryOnly('Греция'), countryOnly('Турция')])).toEqual([
      'Греция',
      'Турция',
    ]);
  });

  // prd 3.7b.8
  it('builds the title from places across chapters', () => {
    const chapters = [
      { ...dates, itemPlaces: [city('Стамбул')] },
      { ...dates, itemPlaces: [city('Измир')] },
    ];

    expect(summaryTitle(chapters)).toBe('Итоги поездки · Стамбул, Измир');
  });

  // prd 3.7b.8
  it('falls back to the trip date range when there are no places', () => {
    const chapters = [
      {
        fromWallMs: Date.UTC(2024, 3, 30, 10),
        toWallMs: Date.UTC(2024, 3, 30, 12),
        itemPlaces: [],
      },
      { fromWallMs: Date.UTC(2024, 4, 1, 9), toWallMs: Date.UTC(2024, 4, 2, 9), itemPlaces: [] },
    ];

    expect(summaryTitle(chapters)).toBe('Итоги поездки · 30 апреля – 2 мая');
  });
});
