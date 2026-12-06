import { describe, expect, it } from 'vitest';

import {
  type CarouselCandidate,
  coverScore,
  mmrSelect,
  type Place,
  rankAlternates,
  selectChapterCarousel,
  selectSummaryCarousel,
  similarity,
  SUMMARY_ALTERNATES_MAX,
  type SummaryCandidate,
  summaryAlternates,
  summaryPlaces,
  summaryTitle,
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
    tieRank: order,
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

function ids(list: ReadonlyArray<{ readonly id: string }>): string[] {
  return list.map((c) => c.id);
}

const city = (name: string): Place => ({ name, country: 'Турция' });
const countryOnly = (country: string): Place => ({ name: null, country });

describe('coverScore', () => {
  // prd 3.7.2
  it('weighs aesthetic 0.6 and quality 0.4 when aesthetic is known', () => {
    expect(coverScore({ aesthetic: 1, quality: 0 })).toBeCloseTo(0.6);
  });

  // prd 3.7.2
  it('equals quality when aesthetic is missing', () => {
    expect(coverScore({ aesthetic: null, quality: 0.3 })).toBe(0.3);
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

  it('is 0 when there is nothing to compare', () => {
    expect(similarity(cand(0), cand(1))).toBe(0);
  });
});

describe('selectChapterCarousel', () => {
  // prd 3.7.2
  it('picks the cover by cover score over raw quality', () => {
    const slides = selectChapterCarousel(
      [cand(0, { quality: 0.9, aesthetic: 0.2 }), cand(1, { quality: 0.5, aesthetic: 0.9 })],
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

  // prd 3.7.4
  it('orders the cover first and the rest chronologically', () => {
    const slides = selectChapterCarousel(
      [cand(0, { quality: 0.6 }), cand(1, { quality: 0.7 }), cand(2, { quality: 0.9 })],
      3,
    );

    expect(ids(slides)).toEqual(['p2', 'p0', 'p1']);
  });
});

describe('mmrSelect', () => {
  // prd 2.1 (seed tie-breaks), prd 3.7.3
  it('breaks exact score ties by the seeded tieRank', () => {
    const pool = [cand(1, { tieRank: 5 }), cand(2, { tieRank: 3 })];

    expect(ids(mmrSelect([cand(0)], pool, 1))).toEqual(['p2']);
  });

  it('stops when no candidate passes canTake', () => {
    expect(mmrSelect([cand(0)], [cand(1), cand(2)], 2, () => false)).toEqual([]);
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

  // prd 3.7b.7
  it('orders the cover first and the rest chronologically', () => {
    const pool = [
      inChapter(0, 0, { quality: 0.3 }),
      inChapter(1, 10, { quality: 0.9 }),
      inChapter(1, 11, { quality: 0.5 }),
    ];

    expect(ids(selectSummaryCarousel(pool, 3))).toEqual(['p10', 'p0', 'p11']);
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
