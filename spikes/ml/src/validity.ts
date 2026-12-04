/**
 * Embedding-validity self-check (T3 fix): catches degenerate vectors (broken EP/kernels, blank inputs)
 * before anybody calibrates thresholds on them. Aggregates only — safe to log and export.
 *
 * A working CLIP-class model on a trip gives pair cosines spread over roughly 0.5–1.0, near-identical
 * frames (≤ 2 s apart, same framing by dHash) at cos > 0.95, and clearly different zero-shot scores.
 * Same thresholds as tools/ml/calibrate.py section 1.
 */
import { hamming, percentile } from './imageMetrics';
import { mulberry32 } from './rng';
import { aestheticScore, cosine, zeroShot } from './scoring';
import type { AestheticHead, ItemRecord, PromptSet } from './types';

/** p95 − p5 of the sampled pair cosine below this = no spread. */
export const MIN_COS_SPREAD = 0.05;
/** Median sampled pair cosine above this = everything looks the same. */
export const MAX_MEDIAN_PAIR_COS = 0.98;
/** Population stdev of the top zero-shot label probability below this = constant classifier. */
export const MIN_ZS_STD = 0.01;
/** Near-identical frames: ≤ 2 s apart AND dHash ≤ 6 (same framing). */
export const NEAR_DT_SEC = 2;
export const NEAR_HAM = 6;
/** Median cosine over near-identical frames below this = the model does not see the same picture. */
export const MIN_NEAR_COS = 0.93;
/** Fraction of (rounded) duplicate vectors above this = constant output. */
export const MAX_IDENTICAL_FRACTION = 0.2;
const PAIR_SAMPLE = 3000;

export type Quantiles = {
  readonly n: number;
  readonly min: number;
  readonly p5: number;
  readonly median: number;
  readonly p95: number;
  readonly max: number;
};

export type Validity = {
  readonly n: number;
  readonly dim: number;
  readonly nonFinite: number;
  /** Random pairs over the whole set (seeded). */
  readonly pairCos: Quantiles;
  readonly pairSpread: number;
  /** Same, split by input path: HEIC–HEIC vs non-HEIC–non-HEIC pairs. */
  readonly pairCosHeic: Quantiles;
  readonly pairCosOther: Quantiles;
  readonly nearIdentical: Quantiles;
  /** 1 − distinct/n over vectors rounded to 4 decimals. */
  readonly identicalFraction: number;
  /** Population stdev over photos of the top zero-shot label probability (centroid mode). */
  readonly zsTopStd: number | null;
  /** Mean / stdev of each label probability. */
  readonly zsLabels: Readonly<Record<string, { mean: number; std: number }>> | null;
  readonly aestheticStd: number | null;
  readonly degenerate: boolean;
  readonly reasons: readonly string[];
  /** Per-item cos vs WASM vectors of the same model (`<variant>@wasm` → quantiles), when cached. */
  readonly agreement?: Readonly<Record<string, Quantiles>>;
};

const r4 = (x: number): number => Number(x.toFixed(4));

export function quantiles(vals: readonly number[]): Quantiles {
  const s = [...vals].sort((a, b) => a - b);
  if (s.length === 0) return { n: 0, min: NaN, p5: NaN, median: NaN, p95: NaN, max: NaN };
  return {
    n: s.length,
    min: r4(s[0] ?? NaN),
    p5: r4(percentile(s, 0.05)),
    median: r4(percentile(s, 0.5)),
    p95: r4(percentile(s, 0.95)),
    max: r4(s[s.length - 1] ?? NaN),
  };
}

function std(vals: readonly number[]): number {
  if (vals.length < 2) return 0;
  const m = vals.reduce((a, b) => a + b, 0) / vals.length;
  return Math.sqrt(vals.reduce((a, b) => a + (b - m) ** 2, 0) / vals.length);
}

type Row = { readonly it: ItemRecord; readonly e: Float32Array };

const isHeic = (it: ItemRecord): boolean => it.ext === 'heic' || it.ext === 'heif';

/** Seeded random pairs (i < j), at most PAIR_SAMPLE; all pairs for small sets. */
function samplePairs(rows: readonly Row[]): [Row, Row][] {
  const all = (rows.length * (rows.length - 1)) / 2;
  const out: [Row, Row][] = [];
  if (all <= PAIR_SAMPLE) {
    for (let i = 0; i < rows.length; i++)
      for (let j = i + 1; j < rows.length; j++) out.push([rows[i] as Row, rows[j] as Row]);
    return out;
  }
  const rnd = mulberry32(7);
  while (out.length < PAIR_SAMPLE) {
    const a = rows[Math.floor(rnd() * rows.length)];
    const b = rows[Math.floor(rnd() * rows.length)];
    if (a && b && a !== b) out.push([a, b]);
  }
  return out;
}

/** Time-sorted neighbours ≤ NEAR_DT_SEC apart with dHash ≤ NEAR_HAM. */
function nearPairs(rows: readonly Row[]): number[] {
  const sorted = [...rows].sort((a, b) => a.it.timeMs - b.it.timeMs);
  const out: number[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i] as Row;
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j] as Row;
      if ((b.it.timeMs - a.it.timeMs) / 1000 > NEAR_DT_SEC) break;
      if (hamming(a.it.dHash, b.it.dHash) <= NEAR_HAM) out.push(cosine(a.e, b.e));
    }
  }
  return out;
}

function identicalFraction(rows: readonly Row[]): number {
  const seen = new Set<string>();
  for (const { e } of rows) seen.add(Array.from(e.subarray(0, 64), (v) => v.toFixed(4)).join());
  return rows.length ? 1 - seen.size / rows.length : 0;
}

function zsStats(
  rows: readonly Row[],
  ps: PromptSet | undefined,
): Pick<Validity, 'zsTopStd' | 'zsLabels'> {
  if (!ps || rows.length < 2) return { zsTopStd: null, zsLabels: null };
  const zs = rows.map((r) => zeroShot(r.e, ps, 'centroid'));
  const zsLabels: Record<string, { mean: number; std: number }> = {};
  for (const l of ps.labels) {
    const v = zs.map((z) => z[l]);
    zsLabels[l] = { mean: r4(v.reduce((a, b) => a + b, 0) / v.length), std: r4(std(v)) };
  }
  return { zsTopStd: r4(std(zs.map((z) => Math.max(...Object.values(z))))), zsLabels };
}

function verdict(v: Omit<Validity, 'degenerate' | 'reasons'>): string[] {
  const reasons: string[] = [];
  if (v.nonFinite > 0) reasons.push(`${String(v.nonFinite)} vectors contain NaN/Inf`);
  if (v.pairCos.median > MAX_MEDIAN_PAIR_COS)
    reasons.push(`median pair cos ${v.pairCos.median.toFixed(3)} > ${String(MAX_MEDIAN_PAIR_COS)}`);
  if (v.pairSpread < MIN_COS_SPREAD)
    reasons.push(`pair cos spread p95−p5 ${v.pairSpread.toFixed(3)} < ${String(MIN_COS_SPREAD)}`);
  if (v.nearIdentical.n >= 3 && v.nearIdentical.median < MIN_NEAR_COS)
    reasons.push(
      `near-identical frames median cos ${v.nearIdentical.median.toFixed(3)} < ${String(MIN_NEAR_COS)}`,
    );
  if (v.zsTopStd !== null && v.zsTopStd < MIN_ZS_STD)
    reasons.push(`zero-shot top-label stdev ${v.zsTopStd.toFixed(4)} < ${String(MIN_ZS_STD)}`);
  if (v.identicalFraction > MAX_IDENTICAL_FRACTION)
    reasons.push(`${(v.identicalFraction * 100).toFixed(0)}% identical vectors`);
  return reasons;
}

/** Validity aggregates of one model:variant over the analysed items. */
export function embeddingValidity(
  items: readonly ItemRecord[],
  emb: ReadonlyMap<string, Float32Array>,
  ps: PromptSet | undefined,
  head: AestheticHead | undefined,
): Validity {
  const rows: Row[] = items.flatMap((it) => {
    const e = emb.get(it.id);
    return e ? [{ it, e }] : [];
  });
  const finite = rows.filter((r) => r.e.every(Number.isFinite));
  const pairs = samplePairs(finite);
  const cos = (ps2: [Row, Row][]): number[] => ps2.map(([a, b]) => cosine(a.e, b.e));
  const all = cos(pairs);
  const base = {
    n: rows.length,
    dim: rows[0]?.e.length ?? 0,
    nonFinite: rows.length - finite.length,
    pairCos: quantiles(all),
    pairSpread: r4(percentile(all, 0.95) - percentile(all, 0.05)),
    pairCosHeic: quantiles(cos(pairs.filter(([a, b]) => isHeic(a.it) && isHeic(b.it)))),
    pairCosOther: quantiles(cos(pairs.filter(([a, b]) => !isHeic(a.it) && !isHeic(b.it)))),
    nearIdentical: quantiles(nearPairs(finite)),
    identicalFraction: r4(identicalFraction(rows)),
    ...zsStats(finite, ps),
    aestheticStd:
      head && finite.length > 1 ? r4(std(finite.map((r) => aestheticScore(r.e, head)))) : null,
  };
  const reasons = verdict(base);
  return { ...base, degenerate: reasons.length > 0, reasons };
}
