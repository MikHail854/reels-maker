import { describe, expect, it } from 'vitest';

import {
  type CarouselCandidate,
  colorFlow,
  HIST_BINS,
  ORDER_MAX_ADJACENT_SIMILARITY,
  ORDER_WEIGHT_COLOR,
  ORDER_WEIGHT_CONTRAST,
  ORDER_WEIGHT_STRENGTH,
  orderFromCover,
  orderScore,
  orderSlides,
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

/** Histogram with all mass in `bins` (split evenly). */
function histIn(...bins: number[]): Float32Array {
  const h = new Float32Array(HIST_BINS);
  for (const b of bins) h[b] = 1 / bins.length;
  return h;
}

function ids(list: ReadonlyArray<{ readonly id: string }>): string[] {
  return list.map((c) => c.id);
}

describe('order constants', () => {
  // prd 3.16.6
  it('uses the weights 0.5 / 0.3 / 0.2 and an adjacent similarity limit of 0.80', () => {
    expect([ORDER_WEIGHT_STRENGTH, ORDER_WEIGHT_CONTRAST, ORDER_WEIGHT_COLOR]).toEqual([
      0.5, 0.3, 0.2,
    ]);
    expect(ORDER_MAX_ADJACENT_SIMILARITY).toBe(0.8);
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

describe('orderSlides', () => {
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

  // prd 3.16.6
  it('puts the strongest first, the second strongest last and the weakest between when N = 3', () => {
    const slides = [
      cand(0, { quality: 0.3 }),
      cand(1, { quality: 0.6 }),
      cand(2, { quality: 0.9 }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p2', 'p0', 'p1']);
  });

  // prd 3.16.6: slot 1 = max strength, slot N = strongest remaining
  it('puts the max-strength slide first and the second strongest last when N ≥ 3', () => {
    const slides = [0.5, 0.9, 0.4, 0.7, 0.6].map((q, i) => cand(i, { quality: q }));

    const ordered = ids(orderSlides(slides));

    expect(ordered[0]).toBe('p1');
    expect(ordered[4]).toBe('p3');
  });

  // prd 3.16.6: strength = kind-weighted cover score
  it('measures strength by the kind-weighted cover score', () => {
    const slides = [
      cand(0, { quality: 0.9, kind: 'food', kindFactor: 0.75 }),
      cand(1, { quality: 0.7 }),
      cand(2, { quality: 0.6 }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p1', 'p2', 'p0']);
  });

  // prd 3.16.6: ties → earliest for slot 1 and slot N
  it('takes the earliest slide for the first and the last slot when strengths tie', () => {
    const slides = [cand(3), cand(1), cand(0), cand(2)];

    const ordered = ids(orderSlides(slides));

    expect(ordered[0]).toBe('p0');
    expect(ordered[3]).toBe('p1');
  });

  // prd 3.16.6: contrast
  it('alternates people and scene slides in the middle when strengths are equal', () => {
    const slides = [cand(0, people), cand(1), cand(2, people), cand(3, people), cand(4), cand(5)];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p4', 'p2', 'p5', 'p3', 'p1']);
  });

  // prd 3.16.6: colorFlow
  it('prefers the histogram closest to the previous slide when strength and contrast are equal', () => {
    const slides = [
      cand(0, { hist: histIn(0) }),
      cand(1, { hist: histIn(40) }),
      cand(2, { hist: histIn(63) }),
      cand(3, { hist: histIn(0, 1) }),
      cand(4, { hist: histIn(0) }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p4', 'p3', 'p2', 'p1']);
  });

  // prd 3.16.6 (main-session decision): null hist → colorFlow 0.5
  it('ranks a slide without a histogram between a close and a disjoint one', () => {
    const slides = [
      cand(0, { hist: histIn(0) }),
      cand(1, { hist: histIn(40) }),
      cand(2, { hist: histIn(63) }),
      cand(3),
      cand(4, { hist: histIn(0) }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p4', 'p3', 'p2', 'p1']);
  });

  // prd 3.16.6: cosine ≥ 0.80 to the previous slide is skipped while another is available
  it('skips a slide similar to the previous one while a dissimilar one remains', () => {
    const slides = [
      cand(0, { quality: 0.9, embedding: unitVector(0) }),
      cand(1, { quality: 0.8, embedding: unitVector(1) }),
      cand(2, { quality: 0.7, embedding: embeddingWithCosine(unitVector(0), 0.85, 5) }),
      cand(3, { quality: 0.5, embedding: unitVector(3) }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p3', 'p2', 'p1']);
  });

  // prd 3.16.6: below the limit the stronger slide still comes next
  it('does not skip a slide whose similarity to the previous one is below 0.80', () => {
    const slides = [
      cand(0, { quality: 0.9, embedding: unitVector(0) }),
      cand(1, { quality: 0.8, embedding: unitVector(1) }),
      cand(2, { quality: 0.7, embedding: embeddingWithCosine(unitVector(0), 0.75, 5) }),
      cand(3, { quality: 0.5, embedding: unitVector(3) }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p2', 'p3', 'p1']);
  });

  // prd 3.16.6: dHash fallback similarity 1 − hamming / 64
  it('uses the dHash similarity when embeddings are missing', () => {
    const slides = [
      cand(0, { quality: 0.9, dHash: 0n }),
      cand(1, { quality: 0.8, dHash: -1n }),
      cand(2, { quality: 0.7, dHash: 0b111n }), // hamming 3 → 0.95
      cand(3, { quality: 0.5, dHash: 0xffff_ffffn }), // hamming 32 → 0.5
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p3', 'p2', 'p1']);
  });

  // prd 3.16.6: used when it is the only one left
  it('uses a similar slide when no dissimilar one remains', () => {
    const slides = [
      cand(0, { quality: 0.9, embedding: unitVector(0) }),
      cand(1, { quality: 0.8, embedding: unitVector(1) }),
      cand(2, { quality: 0.7, embedding: embeddingWithCosine(unitVector(0), 0.9, 5) }),
      cand(3, { quality: 0.5, embedding: embeddingWithCosine(unitVector(0), 0.95, 7) }),
    ];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p2', 'p3', 'p1']);
  });

  // prd 3.16.6: ties → earliest
  it('takes the earliest slide when greedy scores tie exactly', () => {
    const slides = [cand(4), cand(2), cand(0), cand(3), cand(1)];

    expect(ids(orderSlides(slides))).toEqual(['p0', 'p2', 'p3', 'p4', 'p1']);
  });
});

describe('orderFromCover', () => {
  // prd 3.16.6: the picked cover stays in slot 1
  it('keeps the given cover first even when a rest slide is stronger', () => {
    const cover = cand(5, { quality: 0.4 });

    const ordered = orderFromCover(cover, [cand(0, { quality: 0.9 }), cand(1, { quality: 0.3 })]);

    expect(ids(ordered)).toEqual(['p5', 'p1', 'p0']);
  });
});
