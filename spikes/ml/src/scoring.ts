/** Zero-shot (prd 3.3) and aesthetic (prd 3.5) on L2-normalized embeddings. */
import type { ZsLabel } from './config';
import type { AestheticHead, PromptSet, ZsMode } from './types';

function dot(a: Float32Array, b: Float32Array, bOffset: number, dim: number): number {
  let s = 0;
  for (let i = 0; i < dim; i++) s += (a[i] ?? 0) * (b[bOffset + i] ?? 0);
  return s;
}

function softmax(logits: readonly number[]): number[] {
  const max = Math.max(...logits);
  const exps = logits.map((l) => Math.exp(l - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((e) => e / sum);
}

/**
 * zeroShot = softmax(logitScale · cos) over labels (prd 3.3).
 * - `centroid`: one vector per label = re-normalized mean of its prompt vectors (CLIP prompt ensembling).
 * - `sum-prompts`: softmax over every prompt, then probabilities summed per label.
 */
export function zeroShot(emb: Float32Array, ps: PromptSet, mode: ZsMode): Record<ZsLabel, number> {
  const out = {} as Record<ZsLabel, number>;
  if (mode === 'centroid') {
    const probs = softmax(
      ps.labels.map((_, li) => ps.logitScale * dot(emb, ps.centroids, li * ps.dim, ps.dim)),
    );
    ps.labels.forEach((l, li) => (out[l] = probs[li] ?? 0));
    return out;
  }
  const probs = softmax(
    ps.promptLabel.map((_, pi) => ps.logitScale * dot(emb, ps.prompts, pi * ps.dim, ps.dim)),
  );
  ps.labels.forEach((l) => (out[l] = 0));
  probs.forEach((p, pi) => {
    const l = ps.labels[ps.promptLabel[pi] ?? 0];
    if (l) out[l] += p;
  });
  return out;
}

/** LAION aesthetic v1 linear head: score ≈ 1..10 on the normalized embedding; prd 3.5 maps it to 0..1. */
export function aestheticScore(emb: Float32Array, head: AestheticHead): number {
  return dot(head.weights, emb, 0, head.weights.length) + head.bias;
}

export function aestheticNorm(score: number): number {
  return Math.min(1, Math.max(0, (score - 3) / 4)); // prd 3.5
}

export function cosine(a: Float32Array, b: Float32Array): number {
  return dot(a, b, 0, Math.min(a.length, b.length));
}
