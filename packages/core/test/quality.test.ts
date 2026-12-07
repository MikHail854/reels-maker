import { describe, expect, it } from 'vitest';

import {
  FACE_TERM_FLOOR,
  faceTerm,
  photoScorer,
  QUALITY_NO_METRICS,
  QUALITY_WEIGHT_AESTHETIC,
  QUALITY_WEIGHT_COLORFULNESS,
  QUALITY_WEIGHT_EXPOSURE,
  QUALITY_WEIGHT_FACE,
  QUALITY_WEIGHT_SHARPNESS,
  qualityScore,
  sharpnessNorm,
  sharpnessP95,
  sharpnessTileP50,
  SUBJECT_SHARPNESS_REFERENCE_PERCENTILE,
  subjectSharpNorm,
} from '../src/index';
import { makeFaces, makeFeatures, makePhoto } from './factories';

describe('sharpnessP95', () => {
  it('returns the nearest-rank 95th percentile when given 1..100', () => {
    // prd 3.3 sharpnessNorm reference: rank ceil(0.95 · 100) = 95
    const values = Array.from({ length: 100 }, (_, i) => 100 - i);

    const p95 = sharpnessP95(values);

    expect(p95).toBe(95);
  });

  it('returns the maximum when the set is small', () => {
    // prd 3.3: rank ceil(0.95 · 3) = 3
    const p95 = sharpnessP95([10, 30, 20]);

    expect(p95).toBe(30);
  });

  it('ignores null and non-finite values', () => {
    const p95 = sharpnessP95([null, 5, Number.NaN, null]);

    expect(p95).toBe(5);
  });

  it('returns null when no value is available', () => {
    expect(sharpnessP95([])).toBeNull();
    expect(sharpnessP95([null, null])).toBeNull();
  });
});

describe('sharpnessNorm', () => {
  it('divides sharpness by P95', () => {
    // prd 3.3
    expect(sharpnessNorm(25, 100)).toBe(0.25);
  });

  it('caps at 1 when sharpness exceeds P95', () => {
    // prd 3.3 min(1, …)
    expect(sharpnessNorm(250, 100)).toBe(1);
  });

  it('returns null when sharpness or P95 is unknown', () => {
    expect(sharpnessNorm(null, 100)).toBeNull();
    expect(sharpnessNorm(10, null)).toBeNull();
  });

  it('returns 1 when P95 is zero so a degenerate set is not flagged blurry', () => {
    expect(sharpnessNorm(0, 0)).toBe(1);
  });
});

describe('sharpnessTileP50', () => {
  it('uses the 50th percentile', () => {
    // prd 3.15.2
    expect(SUBJECT_SHARPNESS_REFERENCE_PERCENTILE).toBe(0.5);
  });

  it('returns the middle value when n is odd', () => {
    // prd 3.15.2 nearest rank: ceil(0.5 · 5) = 3
    const p50 = sharpnessTileP50([50, 10, 40, 20, 30]);

    expect(p50).toBe(30);
  });

  it('returns the lower middle value when n is even', () => {
    // prd 3.15.2 nearest rank: ceil(0.5 · 4) = 2
    const p50 = sharpnessTileP50([40, 10, 30, 20]);

    expect(p50).toBe(20);
  });

  it('ignores null and non-finite values', () => {
    // prd 3.15.2: photos without tier 2 do not count; [5, 7, 9] → rank 2
    const p50 = sharpnessTileP50([null, 9, Number.NaN, 5, Number.POSITIVE_INFINITY, 7, null]);

    expect(p50).toBe(7);
  });

  it('returns null when no value is available', () => {
    expect(sharpnessTileP50([])).toBeNull();
    expect(sharpnessTileP50([null, Number.NaN])).toBeNull();
  });
});

describe('subjectSharpNorm', () => {
  it('divides tileMax by P50', () => {
    // prd 3.15.2
    expect(subjectSharpNorm(250, 1000)).toBe(0.25);
  });

  it('caps at 1 when tileMax exceeds P50', () => {
    // prd 3.15.2 min(1, …)
    expect(subjectSharpNorm(3000, 1000)).toBe(1);
  });

  it('clamps a negative ratio to 0', () => {
    expect(subjectSharpNorm(-5, 1000)).toBe(0);
  });

  it('returns null when tileMax or P50 is unknown', () => {
    // prd 3.15.2 null-safe like 3.3
    expect(subjectSharpNorm(null, 1000)).toBeNull();
    expect(subjectSharpNorm(10, null)).toBeNull();
  });

  it('returns 1 when P50 is zero or negative', () => {
    // prd 3.15.2: P50 ≤ 0 → 1
    expect(subjectSharpNorm(0, 0)).toBe(1);
    expect(subjectSharpNorm(5, -1)).toBe(1);
  });
});

describe('photoScorer sharpness', () => {
  it('gives full sharpness credit when tileMax reaches P50 despite low global sharpness', () => {
    // prd 3.15.2: quality uses subjectSharpNorm, not sharpnessNorm
    const soft = makePhoto({ features: makeFeatures({ sharpness: 10, sharpnessTileMax: 2000 }) });
    const peers = [1000, 2000, 3000].map((tileMax) =>
      makePhoto({ features: makeFeatures({ sharpness: 10_000, sharpnessTileMax: tileMax }) }),
    );
    const score = photoScorer([soft, ...peers]);

    const { quality, terms } = score(soft);

    expect(terms.subjectSharpNorm).toBe(1); // 2000 / P50 2000
    expect(terms.sharpnessNorm).toBe(0.001); // 10 / P95 10 000, debug only
    expect(quality).toBeCloseTo(
      qualityScore(soft.features ?? makeFeatures(), 1, terms.aesthetic),
      12,
    );
  });

  it('scales the sharpness term by tileMax / P50 below the median', () => {
    // prd 3.15.2
    const photos = [500, 1000, 4000].map((tileMax) =>
      makePhoto({ features: makeFeatures({ sharpnessTileMax: tileMax }) }),
    );
    const score = photoScorer(photos);

    const { quality, terms } = score(photos[0] ?? makePhoto());

    expect(terms.subjectSharpNorm).toBe(0.5); // 500 / P50 1000
    expect(quality).toBeCloseTo(
      qualityScore(makeFeatures({ sharpnessTileMax: 500 }), 0.5, terms.aesthetic),
      12,
    );
  });
});

describe('faceTerm', () => {
  it('computes 0.6 + 0.4·(0.5·smile + 0.5·eyesOpen) when faces are found', () => {
    // prd 3.15.5 faceTerm
    const term = faceTerm(makeFaces({ smile: 0.6, eyesOpen: 0.5 }));

    expect(term).toBeCloseTo(0.6 + 0.4 * (0.5 * 0.6 + 0.5 * 0.5), 12);
  });

  it('returns 0.8 for a neutral face with open eyes', () => {
    // prd 3.5: faces without landmarks → smile 0, eyesOpen 1; prd 3.15.5 formula
    expect(faceTerm(makeFaces({ smile: 0, eyesOpen: 1 }))).toBeCloseTo(0.8, 12);
  });

  it('never drops below the 0.6 floor, even with closed eyes and no smile', () => {
    // prd 3.15.5: people are a bonus, faceTerm ≥ 0.6
    expect(FACE_TERM_FLOOR).toBe(0.6);
    expect(faceTerm(makeFaces({ smile: 0, eyesOpen: 0 }))).toBeCloseTo(0.6, 12);
  });

  it('reaches 1 for a smiling face with open eyes', () => {
    // prd 3.15.5 upper bound
    expect(faceTerm(makeFaces({ smile: 1, eyesOpen: 1 }))).toBeCloseTo(1, 12);
  });

  it('returns null when no face was found', () => {
    // prd 3.5: skipped otherwise
    expect(faceTerm(makeFaces({ boxes: [], count: 0 }))).toBeNull();
  });

  it('returns null when the face model failed', () => {
    // prd 3.2.6
    expect(faceTerm(null)).toBeNull();
  });
});

describe('qualityScore', () => {
  it('weights all five metrics when every metric is available', () => {
    // prd 3.5
    const features = makeFeatures({
      exposure: 0.8,
      colorfulness: 0.4,
      faces: makeFaces({ smile: 1, eyesOpen: 1 }),
    });

    const q = qualityScore(features, 0.6, 0.7);

    const expected =
      (QUALITY_WEIGHT_SHARPNESS * 0.6 +
        QUALITY_WEIGHT_EXPOSURE * 0.8 +
        QUALITY_WEIGHT_COLORFULNESS * 0.4 +
        QUALITY_WEIGHT_AESTHETIC * 0.7 +
        QUALITY_WEIGHT_FACE * 1) /
      (QUALITY_WEIGHT_SHARPNESS +
        QUALITY_WEIGHT_EXPOSURE +
        QUALITY_WEIGHT_COLORFULNESS +
        QUALITY_WEIGHT_AESTHETIC +
        QUALITY_WEIGHT_FACE);
    expect(q).toBeCloseTo(expected, 12);
  });

  it('uses the PRD weights 0.25/0.15/0.10/0.20/0.20', () => {
    // prd 3.5 weight table; aesthetic 0.30 → 0.20 per prd 3.15.4
    expect([
      QUALITY_WEIGHT_SHARPNESS,
      QUALITY_WEIGHT_EXPOSURE,
      QUALITY_WEIGHT_COLORFULNESS,
      QUALITY_WEIGHT_AESTHETIC,
      QUALITY_WEIGHT_FACE,
    ]).toEqual([0.25, 0.15, 0.1, 0.2, 0.2]);
  });

  it('renormalizes over the remaining weights when aesthetic and faces are null', () => {
    // prd 3.5 / 3.2.6: missing metrics get weight 0
    const features = makeFeatures({
      exposure: 0.8,
      colorfulness: 0.4,
      aesthetic: null,
      faces: null,
    });

    const q = qualityScore(features, 0.6, null);

    expect(q).toBeCloseTo((0.25 * 0.6 + 0.15 * 0.8 + 0.1 * 0.4) / 0.5, 12);
  });

  it('skips the face term when no face was found', () => {
    // prd 3.5: faceTerm only if faces.count > 0
    const noFaces = makeFeatures({ faces: makeFaces({ boxes: [], count: 0 }) });
    const nullFaces = makeFeatures({ faces: null });

    expect(qualityScore(noFaces, 0.5, 0.5)).toBeCloseTo(qualityScore(nullFaces, 0.5, 0.5), 12);
  });

  it('uses only tier-1 aesthetic before tier 2 ran', () => {
    // prd 3.5 over available metrics
    const features = makeFeatures({
      sharpness: null,
      exposure: null,
      colorfulness: null,
      faces: null,
    });

    expect(qualityScore(features, null, 0.42)).toBeCloseTo(0.42, 12);
  });

  it('returns the documented fallback when no metric is available', () => {
    const features = makeFeatures({
      sharpness: null,
      exposure: null,
      colorfulness: null,
      faces: null,
      aesthetic: null,
    });

    expect(qualityScore(features, null, null)).toBe(QUALITY_NO_METRICS);
  });

  it('stays within 0..1 for extreme metrics', () => {
    const best = makeFeatures({
      exposure: 1,
      colorfulness: 1,
      faces: makeFaces({ smile: 1, eyesOpen: 1 }),
    });
    const worst = makeFeatures({
      exposure: 0,
      colorfulness: 0,
      faces: makeFaces({ smile: 0, eyesOpen: 0 }),
    });

    expect(qualityScore(best, 1, 1)).toBeCloseTo(1, 12);
    // prd 3.15.5: only the face term floor (0.6) survives in the worst case
    expect(qualityScore(worst, 0, 0)).toBeCloseTo(0.12 / 0.9, 12); // 0.2·0.6 / Σw 0.9
  });
});
