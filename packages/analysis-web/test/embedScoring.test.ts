import { describe, expect, it } from 'vitest';

import {
  aestheticPromptScore,
  type AestheticPromptSet,
  aestheticScore,
  cosine,
  l2Normalize,
  type PromptSet,
  subjectScores,
  type SubjectSet,
  zeroShot,
} from '../src/embedding/scoring';

const SUBJECTS: SubjectSet['labels'] = [
  'people',
  'landscape',
  'city',
  'food',
  'interior',
  'utility',
  'nightlife',
  'animal',
];

/** 8 subject labels × dim 8: label i = unit vector e_i. */
function subjectSet(labels: SubjectSet['labels'] = SUBJECTS): SubjectSet {
  const centroids = new Float32Array(64);
  labels.forEach((_, i) => {
    centroids[i * 8 + i] = 1;
  });
  return { labels, logitScale: 100, centroids, dim: 8 };
}

/**
 * Aesthetic prompts in dim 4: `good` good prompts then `bad` bad prompts, prompt i = unit vector
 * e_(i mod 4).
 */
function aestheticSet(good = 2, bad = 2, logitScale = 100): AestheticPromptSet {
  const vectors = new Float32Array((good + bad) * 4);
  for (let i = 0; i < good + bad; i++) vectors[i * 4 + (i % 4)] = 1;
  return { logitScale, vectors, goodCount: good, badCount: bad, dim: 4 };
}

/** 4 labels × dim 4: label i = unit vector e_i. */
function promptSet(
  labels: PromptSet['labels'] = ['travel', 'screenshot', 'document', 'accidental'],
): PromptSet {
  const centroids = new Float32Array(16);
  labels.forEach((_, i) => {
    centroids[i * 4 + i] = 1;
  });
  return {
    modelId: 'm',
    labels,
    logitScale: 100,
    centroids,
    dim: 4,
    subjects: subjectSet(),
    aesthetic: aestheticSet(),
    version: 1,
    sha256: 'x',
  };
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

describe('subjectScores', () => {
  // prd 3.15.1: an independent softmax over the 8 subject labels
  it('returns all subject labels in label order summing to 1 when scoring an embedding', () => {
    const s = subjectScores(l2Normalize([0.1, 0.9, 0.1, 0, 0, 0, 0, 0.1]), subjectSet());

    expect(Object.keys(s)).toEqual(SUBJECTS);
    expect(Object.values(s).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(s.landscape).toBeGreaterThan(0.99);
  });

  // prd 3.15.1: logit scale 100
  it('applies the logit scale to the cosines when computing the softmax', () => {
    const e = Float32Array.from([0.01, 0, 0, 0, 0, 0, 0, 0.99995]);

    const s = subjectScores(e, subjectSet());

    expect(s.people / s.landscape).toBeCloseTo(Math.exp(100 * 0.01), 3);
  });

  it('maps probabilities by label name when the set orders labels differently', () => {
    const reordered: SubjectSet['labels'] = [...SUBJECTS].reverse();

    const s = subjectScores(Float32Array.from([1, 0, 0, 0, 0, 0, 0, 0]), subjectSet(reordered));

    expect(s.animal).toBeGreaterThan(0.99);
  });

  // prd 3.15.1: independent of the zero-shot softmax
  it('does not change the zero-shot scores of the same embedding', () => {
    const e = l2Normalize([0.2, 0.1, 0.9, 0.1]);
    const a = promptSet();
    const b = { ...a, subjects: subjectSet([...SUBJECTS].reverse()) };

    expect(zeroShot(e, a)).toEqual(zeroShot(e, b));
  });
});

describe('aestheticScore', () => {
  it('returns weights · embedding + bias when scoring an embedding', () => {
    const head = { id: 'h', embeddingModel: 'm', weights: Float32Array.from([2, -1]), bias: 3 };

    expect(aestheticScore(Float32Array.from([0.6, 0.8]), head)).toBeCloseTo(3.4, 6);
  });
});

describe('aestheticPromptScore', () => {
  // prd 3.16.4: softmax(100 · cos) over good + bad prompts, summed over the good set
  it('sums the softmax probabilities of the good prompts', () => {
    const e = l2Normalize([0.3, 0.2, 0.1, 0.4]);

    const score = aestheticPromptScore(e, aestheticSet());

    const exps = [0.3, 0.2, 0.1, 0.4].map((c) =>
      Math.exp(100 * (c / Math.hypot(0.3, 0.2, 0.1, 0.4))),
    );
    const sum = exps.reduce((a, b) => a + b, 0);
    expect(score).toBeCloseTo(((exps[0] ?? 0) + (exps[1] ?? 0)) / sum, 10);
  });

  it('is near 1 when the embedding matches a good prompt and near 0 for a bad one', () => {
    expect(aestheticPromptScore(Float32Array.from([1, 0, 0, 0]), aestheticSet())).toBeGreaterThan(
      0.99,
    );
    expect(aestheticPromptScore(Float32Array.from([0, 0, 1, 0]), aestheticSet())).toBeLessThan(
      0.01,
    );
  });

  it('gives the good share of the prompts when every cosine is equal', () => {
    const e = Float32Array.from([0.5, 0.5, 0.5, 0.5]);

    expect(aestheticPromptScore(e, aestheticSet(1, 3))).toBeCloseTo(0.25, 10);
  });

  it('applies the logit scale to the cosines', () => {
    const e = l2Normalize([0.6, 0.4, 0.4, 0.4]);

    const sharp = aestheticPromptScore(e, aestheticSet(1, 3, 100));
    const flat = aestheticPromptScore(e, aestheticSet(1, 3, 1));

    expect(sharp).toBeGreaterThan(flat);
    expect(flat).toBeGreaterThan(0.25);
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
