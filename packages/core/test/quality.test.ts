import { describe, expect, it } from 'vitest';

import {
  faceTerm,
  QUALITY_NO_METRICS,
  QUALITY_WEIGHT_AESTHETIC,
  QUALITY_WEIGHT_COLORFULNESS,
  QUALITY_WEIGHT_EXPOSURE,
  QUALITY_WEIGHT_FACE,
  QUALITY_WEIGHT_SHARPNESS,
  qualityScore,
  sharpnessNorm,
  sharpnessP95,
} from '../src/index';
import { makeFaces, makeFeatures } from './factories';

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

describe('faceTerm', () => {
  it('computes (0.5 + 0.5·smile) × eyesOpen when faces are found', () => {
    // prd 3.5 faceTerm
    const term = faceTerm(makeFaces({ smile: 0.6, eyesOpen: 0.5 }));

    expect(term).toBeCloseTo((0.5 + 0.5 * 0.6) * 0.5, 12);
  });

  it('returns 0.5 for a neutral face with open eyes', () => {
    // prd 3.5: faces without landmarks → smile 0, eyesOpen 1
    expect(faceTerm(makeFaces({ smile: 0, eyesOpen: 1 }))).toBe(0.5);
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
      aesthetic: 0.7,
      faces: makeFaces({ smile: 1, eyesOpen: 1 }),
    });

    const q = qualityScore(features, 0.6);

    const expected =
      (QUALITY_WEIGHT_SHARPNESS * 0.6 +
        QUALITY_WEIGHT_EXPOSURE * 0.8 +
        QUALITY_WEIGHT_COLORFULNESS * 0.4 +
        QUALITY_WEIGHT_AESTHETIC * 0.7 +
        QUALITY_WEIGHT_FACE * 1) /
      1;
    expect(q).toBeCloseTo(expected, 12);
  });

  it('uses the PRD weights 0.25/0.15/0.10/0.30/0.20', () => {
    // prd 3.5 weight table
    expect([
      QUALITY_WEIGHT_SHARPNESS,
      QUALITY_WEIGHT_EXPOSURE,
      QUALITY_WEIGHT_COLORFULNESS,
      QUALITY_WEIGHT_AESTHETIC,
      QUALITY_WEIGHT_FACE,
    ]).toEqual([0.25, 0.15, 0.1, 0.3, 0.2]);
  });

  it('renormalizes over the remaining weights when aesthetic and faces are null', () => {
    // prd 3.5 / 3.2.6: missing metrics get weight 0
    const features = makeFeatures({
      exposure: 0.8,
      colorfulness: 0.4,
      aesthetic: null,
      faces: null,
    });

    const q = qualityScore(features, 0.6);

    expect(q).toBeCloseTo((0.25 * 0.6 + 0.15 * 0.8 + 0.1 * 0.4) / 0.5, 12);
  });

  it('skips the face term when no face was found', () => {
    // prd 3.5: faceTerm only if faces.count > 0
    const noFaces = makeFeatures({ faces: makeFaces({ boxes: [], count: 0 }) });
    const nullFaces = makeFeatures({ faces: null });

    expect(qualityScore(noFaces, 0.5)).toBeCloseTo(qualityScore(nullFaces, 0.5), 12);
  });

  it('uses only tier-1 aesthetic before tier 2 ran', () => {
    // prd 3.5 over available metrics
    const features = makeFeatures({
      sharpness: null,
      exposure: null,
      colorfulness: null,
      faces: null,
      aesthetic: 0.42,
    });

    expect(qualityScore(features, null)).toBeCloseTo(0.42, 12);
  });

  it('returns the documented fallback when no metric is available', () => {
    const features = makeFeatures({
      sharpness: null,
      exposure: null,
      colorfulness: null,
      faces: null,
      aesthetic: null,
    });

    expect(qualityScore(features, null)).toBe(QUALITY_NO_METRICS);
  });

  it('stays within 0..1 for extreme metrics', () => {
    const best = makeFeatures({
      exposure: 1,
      colorfulness: 1,
      aesthetic: 1,
      faces: makeFaces({ smile: 1, eyesOpen: 1 }),
    });
    const worst = makeFeatures({
      exposure: 0,
      colorfulness: 0,
      aesthetic: 0,
      faces: makeFaces({ smile: 0, eyesOpen: 0 }),
    });

    expect(qualityScore(best, 1)).toBeCloseTo(1, 12);
    expect(qualityScore(worst, 0)).toBe(0);
  });
});
