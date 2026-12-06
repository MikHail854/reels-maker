import { describe, expect, it } from 'vitest';

import {
  aestheticNorm,
  aestheticScore,
  cosine,
  l2Normalize,
  type PromptSet,
  zeroShot,
} from '../src/embedding/scoring';

/** 4 labels × dim 4: label i = unit vector e_i. */
function promptSet(
  labels: PromptSet['labels'] = ['travel', 'screenshot', 'document', 'accidental'],
): PromptSet {
  const centroids = new Float32Array(16);
  labels.forEach((_, i) => {
    centroids[i * 4 + i] = 1;
  });
  return { modelId: 'm', labels, logitScale: 100, centroids, dim: 4, version: 1, sha256: 'x' };
}

describe('zeroShot', () => {
  it('returns all four labels summing to 1 when scoring an embedding', () => {
    // prd 3.3: softmax over all four labels
    const zs = zeroShot(l2Normalize([0.2, 0.1, 0.9, 0.1]), promptSet());

    expect(Object.keys(zs).sort()).toEqual(['accidental', 'document', 'screenshot', 'travel']);
    expect(zs.travel + zs.screenshot + zs.document + zs.accidental).toBeCloseTo(1, 10);
    expect(zs.document).toBeGreaterThan(0.99);
  });

  it('applies logit scale 100 to the cosines when computing the softmax', () => {
    // prd 3.3: p(a)/p(b) = exp(100 · (cos_a − cos_b))
    const e = Float32Array.from([0.01, 0, 0, 0.99995]);

    const zs = zeroShot(e, promptSet());

    expect(zs.travel / zs.screenshot).toBeCloseTo(Math.exp(100 * 0.01), 3);
  });

  it('maps probabilities by label name when the prompt file orders labels differently', () => {
    const zs = zeroShot(
      Float32Array.from([1, 0, 0, 0]),
      promptSet(['document', 'travel', 'screenshot', 'accidental']),
    );

    expect(zs.document).toBeGreaterThan(0.99);
  });
});

describe('aestheticNorm', () => {
  it.each([
    [1, 0],
    [3, 0],
    [5, 0.5],
    [7, 1],
    [10, 1],
  ])('maps head score %d to %d', (s, expected) => {
    // prd 3.5: clamp((s − 3) / 4, 0, 1)
    expect(aestheticNorm(s)).toBeCloseTo(expected, 10);
  });
});

describe('aestheticScore', () => {
  it('returns weights · embedding + bias when scoring an embedding', () => {
    const head = { id: 'h', embeddingModel: 'm', weights: Float32Array.from([2, -1]), bias: 3 };

    expect(aestheticScore(Float32Array.from([0.6, 0.8]), head)).toBeCloseTo(3.4, 6);
  });
});

describe('l2Normalize / cosine', () => {
  it('normalizes to unit length when given a non-zero vector', () => {
    const v = l2Normalize([3, 4]);

    expect(Array.from(v)).toEqual([expect.closeTo(0.6, 6), expect.closeTo(0.8, 6)]);
    expect(cosine(v, v)).toBeCloseTo(1, 6);
  });

  it('keeps a zero vector at zero when normalizing', () => {
    expect(Array.from(l2Normalize([0, 0]))).toEqual([0, 0]);
  });
});
