import { describe, expect, it } from 'vitest';

import {
  AESTHETIC_RANK_SINGLE,
  aestheticRankNorm,
  COVER_WEIGHT_AESTHETIC,
  COVER_WEIGHT_QUALITY,
  photoScorer,
  qualityScore,
} from '../src/index';
import { makeFeatures, makePhoto } from './factories';

describe('aestheticRankNorm', () => {
  // prd 3.15.4: lowest → 0, highest → 1
  it('maps the trip minimum to 0 and the maximum to 1', () => {
    const norm = aestheticRankNorm([4.1, 6.3, 5.2, 7.9]);

    expect(norm(4.1)).toBe(0);
    expect(norm(7.9)).toBe(1);
  });

  // prd 3.15.4: (countBelow + (countEqual − 1) / 2) / (n − 1)
  it('spaces distinct scores evenly by rank, not by value', () => {
    const norm = aestheticRankNorm([1, 2, 9, 10, 3]);

    expect([1, 2, 3, 9, 10].map(norm)).toEqual([0, 0.25, 0.5, 0.75, 1]);
  });

  // prd 3.15.4: ties = mean rank
  it('gives tied scores their mean rank', () => {
    const norm = aestheticRankNorm([5, 6, 6, 6, 7]);

    expect(norm(6)).toBe((1 + (3 - 1) / 2) / 4); // ranks 1, 2, 3 → mean 2 of 4
    expect(norm(5)).toBe(0);
    expect(norm(7)).toBe(1);
  });

  // prd 3.15.4
  it('gives 0.5 to every photo when all scores tie', () => {
    const norm = aestheticRankNorm([5.4, 5.4, 5.4]);

    expect(norm(5.4)).toBe(0.5);
  });

  // prd 3.15.4: single photo → 0.5
  it('returns 0.5 when the trip has a single scored photo', () => {
    const norm = aestheticRankNorm([null, 6.2, Number.NaN]);

    expect(AESTHETIC_RANK_SINGLE).toBe(0.5);
    expect(norm(6.2)).toBe(0.5);
  });

  // prd 3.15.4: photos without s are not ranked
  it('ignores null and non-finite reference values', () => {
    const norm = aestheticRankNorm([null, 3, Number.POSITIVE_INFINITY, 5, Number.NaN, 4, null]);

    expect([3, 4, 5].map(norm)).toEqual([0, 0.5, 1]);
  });

  // prd 3.2.6: aesthetic unavailable → skipped, never 0
  it.each([null, Number.NaN, Number.POSITIVE_INFINITY])('returns null for the score %s', (s) => {
    expect(aestheticRankNorm([3, 4, 5])(s)).toBeNull();
  });

  it('returns null when the trip has no finite score', () => {
    expect(aestheticRankNorm([null, Number.NaN])(5)).toBeNull();
  });

  it('ranks a score outside the reference set against it within 0..1', () => {
    const norm = aestheticRankNorm([3, 4, 5]);

    expect(norm(4.5)).toBe((2 - 0.5) / 2);
    expect(norm(1)).toBe(0);
    expect(norm(9)).toBe(1);
  });

  // determinism: the rank does not depend on the input order
  it('gives the same result for any order of the reference values', () => {
    const values = [6.1, 4.4, 6.1, 5.0, 7.2, 3.9, 5.0];
    const reversed = [...values].reverse();

    const a = aestheticRankNorm(values);
    const b = aestheticRankNorm(reversed);

    expect(values.map(a)).toEqual(values.map(b));
  });

  it('stays fast for a 3000-photo trip', () => {
    const values = Array.from({ length: 3000 }, (_, i) => 1 + ((i * 7919) % 3000) / 333);
    const norm = aestheticRankNorm(values);

    const ranks = values.map(norm);

    expect(ranks.every((r) => r !== null && r >= 0 && r <= 1)).toBe(true);
    expect(Math.min(...(ranks as number[]))).toBe(0);
    expect(Math.max(...(ranks as number[]))).toBe(1);
  });
});

describe('photoScorer aesthetic', () => {
  // prd 3.15.4: aestheticNorm is relative to the trip
  it('lowers a photo aesthetic term when a higher-aesthetic photo joins the trip', () => {
    const target = makePhoto({ features: makeFeatures({ aesthetic: 6 }) });
    const lower = makePhoto({ features: makeFeatures({ aesthetic: 4 }) });
    const higher = makePhoto({ features: makeFeatures({ aesthetic: 7 }) });

    const before = photoScorer([target, lower])(target);
    const after = photoScorer([target, lower, higher])(target);

    expect(before.terms.aesthetic).toBe(1);
    expect(after.terms.aesthetic).toBe(0.5);
    expect(after.quality).toBeLessThan(before.quality);
    expect(after.cover).toBeLessThan(before.cover);
  });

  // prd 3.5, prd 3.7.2, prd 3.15.4
  it('feeds the rank norm into quality and cover and keeps the raw score as a debug term', () => {
    const photos = [5, 6, 7].map((s) => makePhoto({ features: makeFeatures({ aesthetic: s }) }));
    const photo = photos[1] ?? makePhoto();

    const { quality, cover, terms } = photoScorer(photos)(photo);

    expect(terms.aesthetic).toBe(0.5);
    expect(terms.aestheticRaw).toBe(6);
    expect(quality).toBeCloseTo(
      qualityScore(photo.features ?? makeFeatures(), terms.subjectSharpNorm, 0.5),
      12,
    );
    expect(cover).toBeCloseTo(
      (COVER_WEIGHT_AESTHETIC * 0.5 +
        COVER_WEIGHT_QUALITY * qualityScore(photo.features!, terms.subjectSharpNorm, null)) *
        terms.kindFactor,
      12,
    );
  });
});
