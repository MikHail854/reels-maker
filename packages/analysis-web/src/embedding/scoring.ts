/**
 * Vector math, zero-shot (prd 3.3), subject scores (prd 3.15.1) and aesthetic (prd 3.5) on
 * L2-normalized embeddings.
 */
import type { SubjectLabel, SubjectScores, ZeroShotLabel, ZeroShotScores } from '@trip-pack/core';

/** Subject label text embeddings (`prompts.json` `subjectLabels` + `subjectEmbeddings`). */
export type SubjectSet = {
  /** Labels in matrix row order; always `SUBJECT_LABELS` in that order (prd 3.15.1). */
  readonly labels: ReadonlyArray<SubjectLabel>;
  readonly logitScale: number;
  /** Label-major matrix `labels.length × dim` of L2-normalized label centroids. */
  readonly centroids: Float32Array;
  readonly dim: number;
};

/**
 * Aesthetic prompt text embeddings (`prompts.json` `aestheticPrompts` + `aestheticEmbeddings`,
 * prd 3.16.4): one L2-normalized vector per prompt, the good prompts first.
 */
export type AestheticPromptSet = {
  readonly logitScale: number;
  /** Prompt-major matrix `(goodCount + badCount) × dim`; rows `0..goodCount−1` are the good set. */
  readonly vectors: Float32Array;
  readonly goodCount: number;
  readonly badCount: number;
  readonly dim: number;
};

/** Zero-shot label text embeddings (parsed `prompts.json`, see `assets.ts`). */
export type PromptSet = {
  readonly modelId: string;
  /** Labels in matrix row order; always all four {@link ZeroShotLabel}s (prd 3.3). */
  readonly labels: ReadonlyArray<ZeroShotLabel>;
  readonly logitScale: number;
  /** Label-major matrix `labels.length × dim` of L2-normalized label centroids. */
  readonly centroids: Float32Array;
  readonly dim: number;
  /** Subject labels (prd 3.15.1), scored by an independent softmax. */
  readonly subjects: SubjectSet;
  /** Aesthetic prompt sets (prd 3.16.4), scored by a third, independent softmax. */
  readonly aesthetic: AestheticPromptSet;
  readonly version: number;
  /** sha256 of the prompt source the centroids were built from. */
  readonly sha256: string;
};

/** LAION aesthetic predictor V1 linear head (parsed `aesthetic-head.json`). */
export type AestheticHead = {
  readonly id: string;
  readonly embeddingModel: string;
  readonly weights: Float32Array;
  readonly bias: number;
};

/** Dot product of `a` and the `dim` values of `b` starting at `bOffset`. */
export function dot(a: Float32Array, b: Float32Array, bOffset = 0, dim = a.length): number {
  let s = 0;
  for (let i = 0; i < dim; i++) s += (a[i] ?? 0) * (b[bOffset + i] ?? 0);
  return s;
}

/** Cosine of two L2-normalized vectors (= dot product). */
export function cosine(a: Float32Array, b: Float32Array): number {
  return dot(a, b, 0, Math.min(a.length, b.length));
}

/** New L2-normalized copy of `v`; a zero vector stays zero. */
export function l2Normalize(v: ArrayLike<number>): Float32Array {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += (v[i] ?? 0) ** 2;
  const inv = s > 0 ? 1 / Math.sqrt(s) : 0;
  const normalized = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) normalized[i] = (v[i] ?? 0) * inv;
  return normalized;
}

function softmax(logits: readonly number[]): number[] {
  if (logits.length === 0) return [];
  const max = Math.max(...logits);
  const exps = logits.map((l) => Math.exp(l - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((e) => e / sum);
}

/**
 * `zeroShot = softmax(logitScale · cos(embedding, label centroid))` over all four labels
 * (prd 3.3: all labels stay in the softmax although only `document` is used by a rule).
 */
export function zeroShot(embedding: Float32Array, prompts: PromptSet): ZeroShotScores {
  const probs = softmax(
    prompts.labels.map(
      (_, li) =>
        prompts.logitScale * dot(embedding, prompts.centroids, li * prompts.dim, prompts.dim),
    ),
  );
  const out: Record<ZeroShotLabel, number> = {
    travel: 0,
    screenshot: 0,
    document: 0,
    accidental: 0,
  };
  prompts.labels.forEach((label, li) => {
    out[label] = probs[li] ?? 0;
  });
  return out;
}

/**
 * `subject = softmax(logitScale · cos(embedding, subject centroid))` over the subject labels
 * (prd 3.15.1): a second softmax, independent of {@link zeroShot}.
 */
export function subjectScores(embedding: Float32Array, set: SubjectSet): SubjectScores {
  const probs = softmax(
    set.labels.map(
      (_, li) => set.logitScale * dot(embedding, set.centroids, li * set.dim, set.dim),
    ),
  );
  const out: Record<SubjectLabel, number> = {
    people: 0,
    landscape: 0,
    city: 0,
    food: 0,
    interior: 0,
    utility: 0,
    nightlife: 0,
    animal: 0,
  };
  set.labels.forEach((label, li) => {
    out[label] = probs[li] ?? 0;
  });
  return out;
}

/**
 * Raw LAION aesthetic score (≈ 1..10) of an L2-normalized embedding. Stored raw in the features
 * (prd 3.15.1); core owns the mapping to 0..1.
 */
export function aestheticScore(embedding: Float32Array, head: AestheticHead): number {
  return dot(head.weights, embedding, 0, head.weights.length) + head.bias;
}

/**
 * Prompt aesthetic 0..1 (prd 3.16.4): `softmax(logitScale · cos(embedding, prompt))` over every
 * good and bad prompt vector, summed over the good prompts.
 */
export function aestheticPromptScore(embedding: Float32Array, set: AestheticPromptSet): number {
  const count = set.goodCount + set.badCount;
  // Reuse logits for exponentials. Keep the original softmax reduction order.
  const logits = new Float64Array(count);
  let max = -Infinity;
  for (let i = 0; i < count; i++) {
    const score = set.logitScale * dot(embedding, set.vectors, i * set.dim, set.dim);
    logits[i] = score;
    max = Math.max(max, score);
  }
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const exp = Math.exp(logits[i]! - max);
    logits[i] = exp;
    sum += exp;
  }
  let good = 0;
  for (let i = 0; i < set.goodCount; i++) good += logits[i]! / sum;
  return Math.min(1, Math.max(0, good));
}
