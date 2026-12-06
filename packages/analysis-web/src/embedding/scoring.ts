/** Vector math, zero-shot (prd 3.3) and aesthetic (prd 3.5) on L2-normalized embeddings. */
import type { ZeroShotLabel, ZeroShotScores } from '@trip-pack/core';

import { AESTHETIC_SCORE_OFFSET, AESTHETIC_SCORE_RANGE } from './constants';

/** Zero-shot label text embeddings (parsed `prompts.json`, see `assets.ts`). */
export type PromptSet = {
  readonly modelId: string;
  /** Labels in matrix row order; always all four {@link ZeroShotLabel}s (prd 3.3). */
  readonly labels: ReadonlyArray<ZeroShotLabel>;
  readonly logitScale: number;
  /** Label-major matrix `labels.length × dim` of L2-normalized label centroids. */
  readonly centroids: Float32Array;
  readonly dim: number;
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
  return Float32Array.from({ length: v.length }, (_, i) => (v[i] ?? 0) * inv);
}

function softmax(logits: readonly number[]): number[] {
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

/** Raw LAION aesthetic score (≈ 1..10) of an L2-normalized embedding. */
export function aestheticScore(embedding: Float32Array, head: AestheticHead): number {
  return dot(head.weights, embedding, 0, head.weights.length) + head.bias;
}

/** Aesthetic 0..1 = `clamp((s − 3) / 4, 0, 1)` (prd 3.5). */
export function aestheticNorm(score: number): number {
  return Math.min(1, Math.max(0, (score - AESTHETIC_SCORE_OFFSET) / AESTHETIC_SCORE_RANGE));
}
