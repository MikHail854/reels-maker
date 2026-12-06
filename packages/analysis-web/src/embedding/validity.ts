/**
 * Embedding-validity self-check (T3 fix, ported from `spikes/ml/src/validity.ts`): catches degenerate
 * vectors from a broken runtime (T3: the ORT Web WebGPU EP gave pair cos ≈ 0.998 for every photo)
 * before anything is decided on them. Aggregates only — safe to log.
 *
 * Used at model load on the synthetic probes (known-answer + spread checks) and reusable by the
 * orchestrator on a whole trip (spread checks only).
 */
import {
  MAX_IDENTICAL_FRACTION,
  MAX_MEDIAN_PAIR_COS,
  MIN_COS_SPREAD,
  MIN_PROBE_REFERENCE_COS,
  VALIDITY_PAIR_SAMPLE,
} from './constants';
import { cosine } from './scoring';

/** Result of {@link checkEmbeddingValidity}. */
export type EmbeddingValidity = {
  readonly n: number;
  /** Vectors with NaN/Infinity. */
  readonly nonFinite: number;
  /** Median / p95 − p5 of (sampled) pair cosines; null with fewer than 2 finite vectors. */
  readonly pairCosMedian: number | null;
  readonly pairCosSpread: number | null;
  /** 1 − distinct / n over vectors rounded to 4 decimals (first 64 values). */
  readonly identicalFraction: number;
  /** Lowest cosine to the given references; null without references. */
  readonly minReferenceCos: number | null;
  readonly degenerate: boolean;
  /** Diagnostic reasons (English); empty when valid. */
  readonly reasons: ReadonlyArray<string>;
};

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const a = sorted[lo] ?? NaN;
  const b = sorted[hi] ?? NaN;
  return a + (b - a) * (idx - lo);
}

/** Deterministic LCG in [0, 1) (no Math.random: results must be reproducible). */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** All pairs (i < j), or {@link VALIDITY_PAIR_SAMPLE} seeded random pairs on large sets. */
function pairCosines(vectors: readonly Float32Array[]): number[] {
  const n = vectors.length;
  const out: number[] = [];
  if ((n * (n - 1)) / 2 <= VALIDITY_PAIR_SAMPLE) {
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++)
        out.push(cosine(vectors[i] as Float32Array, vectors[j] as Float32Array));
    }
    return out;
  }
  const rnd = lcg(7);
  while (out.length < VALIDITY_PAIR_SAMPLE) {
    const i = Math.floor(rnd() * n);
    const j = Math.floor(rnd() * n);
    if (i !== j) out.push(cosine(vectors[i] as Float32Array, vectors[j] as Float32Array));
  }
  return out;
}

function identicalFraction(vectors: readonly Float32Array[]): number {
  const seen = new Set<string>();
  for (const v of vectors) seen.add(Array.from(v.subarray(0, 64), (x) => x.toFixed(4)).join());
  return vectors.length ? 1 - seen.size / vectors.length : 0;
}

function referenceCos(
  vectors: readonly Float32Array[],
  references: readonly Float32Array[] | undefined,
): number | null {
  if (references === undefined) return null;
  return Math.min(
    ...vectors.map((v, i) => {
      const ref = references[i];
      return ref === undefined ? -1 : cosine(v, ref);
    }),
  );
}

function verdict(v: Omit<EmbeddingValidity, 'degenerate' | 'reasons'>): string[] {
  const reasons: string[] = [];
  if (v.n === 0) reasons.push('no vectors');
  if (v.nonFinite > 0) reasons.push(`${String(v.nonFinite)} vectors contain NaN/Inf`);
  if (v.pairCosMedian !== null && v.pairCosMedian > MAX_MEDIAN_PAIR_COS)
    reasons.push(`median pair cos ${v.pairCosMedian.toFixed(3)} > ${String(MAX_MEDIAN_PAIR_COS)}`);
  if (v.pairCosSpread !== null && v.pairCosSpread < MIN_COS_SPREAD)
    reasons.push(`pair cos spread ${v.pairCosSpread.toFixed(3)} < ${String(MIN_COS_SPREAD)}`);
  if (v.identicalFraction > MAX_IDENTICAL_FRACTION)
    reasons.push(`${(v.identicalFraction * 100).toFixed(0)}% identical vectors`);
  if (v.minReferenceCos !== null && !(v.minReferenceCos >= MIN_PROBE_REFERENCE_COS))
    reasons.push(
      `min cos to reference ${v.minReferenceCos.toFixed(3)} < ${String(MIN_PROBE_REFERENCE_COS)}`,
    );
  return reasons;
}

/**
 * Checks L2-normalized embeddings for degenerate output. With `references` (same order and length
 * as `vectors`), every vector must also be close to its reference (known-answer test).
 */
export function checkEmbeddingValidity(
  vectors: readonly Float32Array[],
  references?: readonly Float32Array[],
): EmbeddingValidity {
  const finite = vectors.filter((v) => v.every(Number.isFinite));
  const cos = pairCosines(finite).sort((a, b) => a - b);
  const base = {
    n: vectors.length,
    nonFinite: vectors.length - finite.length,
    pairCosMedian: cos.length ? percentile(cos, 0.5) : null,
    pairCosSpread: cos.length ? percentile(cos, 0.95) - percentile(cos, 0.05) : null,
    identicalFraction: identicalFraction(vectors),
    minReferenceCos: vectors.length ? referenceCos(vectors, references) : null,
  };
  const reasons = verdict(base);
  return { ...base, degenerate: reasons.length > 0, reasons };
}
