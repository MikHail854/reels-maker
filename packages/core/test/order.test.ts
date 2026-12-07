import { describe, expect, it } from 'vitest';

import {
  type CarouselCandidate,
  colorFlow,
  HIST_BINS,
  ORDER_MAX_ADJACENT_SIMILARITY,
  ORDER_MAX_KIND_RUN,
  ORDER_WEIGHT_COLOR,
  ORDER_WEIGHT_CONTRAST,
  ORDER_WEIGHT_STRENGTH,
  orderFromCover,
  orderScore,
  orderSlides,
  similarity,
} from '../src/index';
import { embeddingWithCosine, unitVector } from './factories';

/** Candidate `order` (capture position): scene, quality 0.5, nothing to compare unless given. */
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

const people = { kind: 'people', kindFactor: 1 } as const;
const food = { kind: 'food', kindFactor: 1 } as const;

/** Histogram with all mass in `bins` (split evenly). */
function histIn(...bins: number[]): Float32Array {
  const h = new Float32Array(HIST_BINS);
  for (const b of bins) h[b] = 1 / bins.length;
  return h;
}

function ids(list: ReadonlyArray<{ readonly id: string }>): string[] {
  return list.map((c) => c.id);
}

/**
 * Two 3-d embeddings whose dot product (as `similarity` sums it in float64) is exactly 0.8:
 * `fround(0.8)` plus the float32 high and low parts of the remainder.
 */
function exactCosine08(): [Float32Array, Float32Array] {
  const x = Math.fround(0.8);
  const hi = Math.fround(0.8 - x);
  const lo = Math.fround(0.8 - x - hi);
  return [Float32Array.of(1, 1, 1), Float32Array.of(x, hi, lo)];
}

describe('order constants', () => {
  // prd 3.16.6
  it('uses the weights 0.5 / 0.3 / 0.2, a similarity limit of 0.80 and a kind run of 2', () => {
    expect([ORDER_WEIGHT_STRENGTH, ORDER_WEIGHT_CONTRAST, ORDER_WEIGHT_COLOR]).toEqual([
      0.5, 0.3, 0.2,
    ]);
    expect(ORDER_MAX_ADJACENT_SIMILARITY).toBe(0.8);
    expect(ORDER_MAX_KIND_RUN).toBe(2);
  });
});

describe('colorFlow', () => {
  // prd 3.16.6: 1 − min(1, L1 / 2)
  it('is 1 for identical, 0 for disjoint and 0.5 for half-overlapping histograms', () => {
    const a = cand(0, { hist: histIn(0) });

    expect(colorFlow(a, cand(1, { hist: histIn(0) }))).toBe(1);
    expect(colorFlow(a, cand(1, { hist: histIn(63) }))).toBe(0);
    expect(colorFlow(a, cand(1, { hist: histIn(0, 1) }))).toBe(0.5);
  });

  // prd 3.16.6 (main-session decision): neutral 0.5
  it('is 0.5 when a histogram is missing or the lengths differ', () => {
    const a = cand(0, { hist: histIn(0) });

    expect(colorFlow(a, cand(1))).toBe(0.5);
    expect(colorFlow(cand(1), a)).toBe(0.5);
    expect(colorFlow(a, cand(1, { hist: new Float32Array(8) }))).toBe(0.5);
  });
});

describe('orderScore', () => {
  // prd 3.16.6
  it('is 0.5·strength + 0.3·contrast + 0.2·colorFlow', () => {
    const prev = cand(0, { hist: histIn(0) });
    const c = cand(1, { quality: 0.8, hist: histIn(0, 1), ...people });

    expect(orderScore(prev, c)).toBeCloseTo(0.5 * 0.8 + 0.3 * 1 + 0.2 * 0.5, 12);
  });
});

describe('orderSlides — size and strength', () => {
  // prd 3.16.6
  it('returns no slides for an empty set', () => {
    expect(orderSlides([])).toEqual([]);
  });

  // prd 3.16.6
  it('returns the single slide when N = 1', () => {
    expect(ids(orderSlides([cand(0)]))).toEqual(['p0']);
  });

  // prd 3.16.6
  it('puts the stronger slide first and the other second when N = 2', () => {
    expect(ids(orderSlides([cand(0, { quality: 0.4 }), cand(1, { quality: 0.9 })]))).toEqual([
      'p1',
      'p0',
    ]);
  });

  // prd 3.16.6: no slot reserved for the end
  it('orders three scene slides by strength when N = 3', () => {
    const slides = [
      cand(0, { quality: 0.3 }),
      cand(1, { quality: 0.6 }),
      cand(2, { quality: 0.9 }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p2', 'p1', 'p0']);
  });

  // prd 3.16.6: the weaker slides go last
  it('puts the weakest slides last when only strength differs', () => {
    const slides = [0.5, 0.9, 0.4, 0.7, 0.6].map((q, i) => cand(i, { quality: q }));

    expect(ids(orderSlides(slides))).toEqual(['p1', 'p3', 'p4', 'p0', 'p2']);
  });

  // prd 3.16.6: strength = kind-weighted cover score
  it('measures strength by the kind-weighted cover score', () => {
    const slides = [
      cand(0, { quality: 0.9, kind: 'food', kindFactor: 0.75 }),
      cand(1, { quality: 0.7 }),
      cand(2, { quality: 0.6 }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p1', 'p0', 'p2']);
  });

  // prd 3.16.6: ties → earliest
  it('takes the earliest slide in every slot when all scores tie', () => {
    const slides = [cand(4), cand(2), cand(0), cand(3), cand(1)];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p1', 'p2', 'p3', 'p4']);
  });

  // review: inputs are read-only
  it('does not mutate the input arrays', () => {
    const slides = [cand(2, { quality: 0.3 }), cand(0, { quality: 0.9 }), cand(1, people)];
    const rest = [cand(4, { quality: 0.8 }), cand(3, people)];
    const before = ids(slides);
    const restBefore = ids(rest);

    orderSlides(slides);
    orderFromCover(cand(9), rest);

    expect(ids(slides)).toEqual(before);
    expect(ids(rest)).toEqual(restBefore);
  });
});

describe('orderSlides — slot 2', () => {
  // prd 3.16.6: slot 2 = strongest remaining of the other group
  it('puts the strongest people slide second after a scene cover', () => {
    const slides = [
      cand(0, { quality: 0.9 }),
      cand(1, { quality: 0.8 }),
      cand(2, { quality: 0.5, ...people }),
      cand(3, { quality: 0.7 }),
    ];

    expect(ids(orderSlides(slides))[1]).toBe('p2');
  });

  // prd 3.16.6: scene = any other kind or none
  it('puts the strongest scene slide second after a people cover', () => {
    const slides = [
      cand(0, { quality: 0.9, ...people }),
      cand(1, { quality: 0.8, ...people }),
      cand(2, { quality: 0.4, ...food }),
      cand(3, { quality: 0.3 }),
    ];

    expect(ids(orderSlides(slides))[1]).toBe('p2');
  });

  // prd 3.16.6: none of the other group → strongest remaining
  it('puts the strongest remaining slide second when all slides are of one group', () => {
    const slides = [
      cand(0, { quality: 0.5, ...people }),
      cand(1, { quality: 0.9, ...people }),
      cand(2, { quality: 0.7, ...people }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p1', 'p2', 'p0']);
  });

  // prd 3.16.6: similarity ≥ 0.80 to the cover is skipped, before the group preference
  it('skips an other-group slide similar to the cover for a dissimilar one', () => {
    const slides = [
      cand(0, { quality: 0.9, embedding: unitVector(0), ...people }),
      cand(1, { quality: 0.8, embedding: embeddingWithCosine(unitVector(0), 0.85, 5) }),
      cand(2, { quality: 0.5, embedding: unitVector(2) }),
      cand(3, { quality: 0.7, embedding: unitVector(3), ...people }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p2', 'p3', 'p1']);
  });

  // prd 3.16.6: dissimilar pool without the other group → strongest in the pool
  it('takes the strongest dissimilar slide when only similar ones are of the other group', () => {
    const slides = [
      cand(0, { quality: 0.9, embedding: unitVector(0) }),
      cand(1, { quality: 0.8, embedding: embeddingWithCosine(unitVector(0), 0.9, 5), ...people }),
      cand(2, { quality: 0.4, embedding: unitVector(2) }),
      cand(3, { quality: 0.6, embedding: unitVector(3) }),
    ];

    expect(ids(orderSlides(slides))[1]).toBe('p3');
  });

  // prd 3.16.6: all similar → the group preference over all remaining
  it('prefers the other group among all slides when every slide is similar to the cover', () => {
    const slides = [
      cand(0, { quality: 0.9, embedding: unitVector(0) }),
      cand(1, { quality: 0.8, embedding: embeddingWithCosine(unitVector(0), 0.9, 5) }),
      cand(2, { quality: 0.5, embedding: embeddingWithCosine(unitVector(0), 0.85, 7), ...people }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p2', 'p1']);
  });

  // prd 3.16.6: similarity exactly 0.80 counts as similar (≥)
  it('skips a slide whose similarity to the cover is exactly 0.80', () => {
    const [a, b] = exactCosine08();
    const cover = cand(0, { quality: 0.9, embedding: a });
    const twin = cand(1, { quality: 0.8, embedding: b });

    expect(similarity(cover, twin)).toBe(0.8);
    expect(ids(orderSlides([cover, twin, cand(2, { quality: 0.5 })]))).toEqual(['p0', 'p2', 'p1']);
  });
});

describe('orderSlides — slots 3…N', () => {
  // prd 3.16.6: contrast
  it('alternates people and scene slides when strengths are equal', () => {
    const slides = [cand(0, people), cand(1), cand(2, people), cand(3, people), cand(4), cand(5)];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p1', 'p2', 'p4', 'p3', 'p5']);
  });

  // prd 3.16.6: colorFlow
  it('prefers the histogram closest to the previous slide when strength and contrast are equal', () => {
    const slides = [
      cand(0, { hist: histIn(0) }),
      cand(1, { hist: histIn(0) }),
      cand(2, { hist: histIn(63) }),
      cand(3, { hist: histIn(0, 1) }),
      cand(4, { hist: histIn(0) }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p1', 'p4', 'p3', 'p2']);
  });

  // prd 3.16.6 (main-session decision): null hist → colorFlow 0.5
  it('ranks a slide without a histogram between a close and a disjoint one', () => {
    const slides = [
      cand(0, { hist: histIn(0) }),
      cand(1, { hist: histIn(0) }),
      cand(2, { hist: histIn(63) }),
      cand(3),
      cand(4, { hist: histIn(0) }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p1', 'p4', 'p3', 'p2']);
  });

  // prd 3.16.6: (b) cosine ≥ 0.80 to the previous slide is skipped while another is available
  it('skips a slide similar to the previous one while a dissimilar one remains', () => {
    const slides = [
      cand(0, { quality: 0.9, embedding: unitVector(0) }),
      cand(1, { quality: 0.8, embedding: unitVector(1) }),
      cand(2, { quality: 0.7, embedding: embeddingWithCosine(unitVector(1), 0.85, 5) }),
      cand(3, { quality: 0.5, embedding: unitVector(3) }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p1', 'p3', 'p2']);
  });

  // prd 3.16.6: (b) at exactly 0.80
  it('skips a slide whose similarity to the previous one is exactly 0.80', () => {
    const [a, b] = exactCosine08();
    const slides = [
      cand(0, { quality: 0.9 }),
      cand(1, { quality: 0.8, embedding: a }),
      cand(2, { quality: 0.7, embedding: b }),
      cand(3, { quality: 0.5 }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p1', 'p3', 'p2']);
  });

  // prd 3.16.6: below the limit the stronger slide still comes next
  it('does not skip a slide whose similarity to the previous one is below 0.80', () => {
    const slides = [
      cand(0, { quality: 0.9, embedding: unitVector(0) }),
      cand(1, { quality: 0.8, embedding: unitVector(1) }),
      cand(2, { quality: 0.7, embedding: embeddingWithCosine(unitVector(1), 0.75, 5) }),
      cand(3, { quality: 0.5, embedding: unitVector(3) }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p1', 'p2', 'p3']);
  });

  // prd 3.16.6: dHash fallback similarity 1 − hamming / 64
  it('uses the dHash similarity when embeddings are missing', () => {
    const slides = [
      cand(0, { quality: 0.9, dHash: -1n }),
      cand(1, { quality: 0.8, dHash: 0n }),
      cand(2, { quality: 0.7, dHash: 0b111n }), // hamming 3 to p1 → 0.95
      cand(3, { quality: 0.5, dHash: 0xffff_ffffn }), // hamming 32 to p1 → 0.5
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p1', 'p3', 'p2']);
  });

  // prd 3.16.6: else all
  it('uses a similar slide when no dissimilar one remains', () => {
    const slides = [
      cand(0, { quality: 0.9, embedding: unitVector(0) }),
      cand(1, { quality: 0.8, embedding: unitVector(1) }),
      cand(2, { quality: 0.7, embedding: embeddingWithCosine(unitVector(1), 0.9, 5) }),
      cand(3, { quality: 0.5, embedding: embeddingWithCosine(unitVector(1), 0.95, 7) }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p1', 'p2', 'p3']);
  });

  // prd 3.16.6: (a) run limit
  it('defers a third food slide in a row when a slide of another kind remains', () => {
    const slides = [
      cand(0, { quality: 0.9, ...food }),
      cand(1, { quality: 0.8, ...food }),
      cand(2, { quality: 0.7, ...food }),
      cand(3, { quality: 0.3 }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p1', 'p3', 'p2']);
  });

  // prd 3.16.6: else all
  it('puts a third food slide in a row when nothing else remains', () => {
    const slides = [0.9, 0.8, 0.7, 0.6].map((q, i) => cand(i, { quality: q, ...food }));

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p1', 'p2', 'p3']);
  });

  // prd 3.16.6: null kind never matches
  it('never counts slides without a kind as a run', () => {
    const slides = [
      cand(0, { quality: 0.9 }),
      cand(1, { quality: 0.8 }),
      cand(2, { quality: 0.7 }),
      cand(3, { quality: 0.2, ...food }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p1', 'p2', 'p3']);
  });

  // prd 3.16.6: (a) is preferred over (b)
  it('takes a run-breaking similar slide over a dissimilar third food slide', () => {
    const slides = [
      cand(0, { quality: 0.9, embedding: unitVector(0), ...food }),
      cand(1, { quality: 0.8, embedding: unitVector(1), ...food }),
      cand(2, { quality: 0.7, embedding: unitVector(2), ...food }),
      cand(3, {
        quality: 0.5,
        embedding: embeddingWithCosine(unitVector(1), 0.9, 6),
        kind: 'landscape',
        kindFactor: 1,
      }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p1', 'p3', 'p2']);
  });

  // prd 3.16.6: else those passing (b)
  it('takes a dissimilar slide when every remaining slide extends the run', () => {
    const slides = [
      cand(0, { quality: 0.9, embedding: unitVector(0), ...food }),
      cand(1, { quality: 0.8, embedding: unitVector(1), ...food }),
      cand(2, { quality: 0.7, embedding: embeddingWithCosine(unitVector(1), 0.9, 5), ...food }),
      cand(3, { quality: 0.5, embedding: unitVector(3), ...food }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p1', 'p3', 'p2']);
  });
});

describe('orderSlides — run-limit lookahead', () => {
  /** `true` when some 3 consecutive slides share a non-null kind. */
  function hasKindRunOfThree(list: ReadonlyArray<CarouselCandidate>): boolean {
    return list.some(
      (c, i) =>
        i >= 2 && c.kind !== null && list[i - 1]?.kind === c.kind && list[i - 2]?.kind === c.kind,
    );
  }

  // prd 3.16.6 (a): lookahead — eval t36b ended a chapter with food, food, food
  it('pulls a weak food slide forward so three food slides never end the carousel', () => {
    const k = (kind: CarouselCandidate['kind']) => ({ kind, kindFactor: 1 });
    const slides = [
      cand(0, { quality: 0.95, ...k('landscape') }),
      cand(1, { quality: 0.9, ...k('city') }),
      cand(2, { quality: 0.88, ...people }),
      cand(3, { quality: 0.85, ...k('landscape') }),
      cand(4, { quality: 0.82, ...k('city') }),
      cand(5, { quality: 0.8 }),
      cand(6, { quality: 0.78, ...people }),
      cand(7, { quality: 0.3, ...food }),
      cand(8, { quality: 0.29, ...food }),
      cand(9, { quality: 0.28, ...food }),
    ];

    const ordered = orderSlides(slides);

    expect(ordered).toHaveLength(10);
    expect(hasKindRunOfThree(ordered)).toBe(false);
    expect(ordered.findIndex((c) => c.kind === 'food')).toBeLessThan(7);
  });

  // prd 3.16.6: infeasible pool → fallback chain still orders every slide
  it('orders every slide by strength when only food slides follow the cover', () => {
    const slides = [
      cand(0, { quality: 0.95, kind: 'city', kindFactor: 1 }),
      ...[0.8, 0.7, 0.6, 0.5].map((q, i) => cand(1 + i, { quality: q, ...food })),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p1', 'p2', 'p3', 'p4']);
  });

  // prd 3.16.6: others_K includes null kinds
  it('counts a slide without a kind as an other slide for the lookahead', () => {
    const slides = [
      cand(0, { quality: 0.95, kind: 'city', kindFactor: 1 }),
      cand(1, { quality: 0.9, kind: 'city', kindFactor: 1 }),
      cand(2, { quality: 0.85, kind: 'landscape', kindFactor: 1 }),
      cand(3, { quality: 0.2 }),
      ...[0.15, 0.14, 0.13].map((q, i) => cand(4 + i, { quality: q, ...food })),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p1', 'p2', 'p4', 'p3', 'p5', 'p6']);
  });
});

describe('orderFromCover', () => {
  // prd 3.16.6: the picked cover stays in slot 1
  it('keeps the given cover first even when a rest slide is stronger', () => {
    const cover = cand(5, { quality: 0.4 });

    const ordered = orderFromCover(cover, [cand(0, { quality: 0.9 }), cand(1, { quality: 0.3 })]);

    expect(ids(ordered)).toEqual(['p5', 'p0', 'p1']);
  });
});
