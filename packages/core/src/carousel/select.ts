/**
 * Chapter carousel selection (prd 3.7): cover, greedy MMR for variety, story order and alternates.
 * Works on ids + scores only; slides (framing, color) are built by the caller.
 */

/** Weight of `aesthetic` in the cover score. */
export const COVER_WEIGHT_AESTHETIC = 0.6; // prd 3.7.2
/** Weight of `quality` in the cover score. */
export const COVER_WEIGHT_QUALITY = 0.4; // prd 3.7.2
/** MMR trade-off λ between quality and novelty: `λ·quality − (1 − λ)·maxSim`. */
export const MMR_LAMBDA = 0.6; // prd 3.7.3, prd 3.7b.6
/** Bits of a dHash (similarity fallback `1 − hamming / 64`). */
const DHASH_BITS = 64; // prd 3.7.3

/** A photo that may become a slide, with everything selection needs. */
export type CarouselCandidate = {
  readonly id: string;
  /** Position in the trip's capture order (0 = earliest); "earliest" and "chronological" use it. */
  readonly order: number;
  /** Quality 0..1 (prd 3.5). */
  readonly quality: number;
  /** Aesthetic 0..1 or `null` when the model was unavailable (prd 3.2.6). */
  readonly aesthetic: number | null;
  /** L2-normalized embedding or `null`. */
  readonly embedding: Float32Array | null;
  /** 64-bit dHash or `null` when the item has no features. */
  readonly dHash: bigint | null;
  /** Seeded tie-break rank (lower wins exact MMR score ties); unique per candidate. */
  readonly tieRank: number;
};

/**
 * Cover score (prd 3.7.2): `0.6·aesthetic + 0.4·quality`; without aesthetic just `quality`.
 */
export function coverScore(c: Pick<CarouselCandidate, 'quality' | 'aesthetic'>): number {
  return c.aesthetic === null
    ? c.quality
    : COVER_WEIGHT_AESTHETIC * c.aesthetic + COVER_WEIGHT_QUALITY * c.quality;
}

function popcount32(x: number): number {
  let v = x - ((x >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24) & 0xff;
}

function hamming64(a: bigint, b: bigint): number {
  const x = BigInt.asUintN(64, a ^ b);
  return popcount32(Number(x & 0xffff_ffffn)) + popcount32(Number(x >> 32n));
}

/**
 * Similarity of two candidates (prd 3.7.3): `cosine(embedding)` when both have embeddings of the
 * same dimension, else `1 − hamming(dHash) / 64`, else 0 (nothing to compare).
 */
export function similarity(a: CarouselCandidate, b: CarouselCandidate): number {
  const ea = a.embedding;
  const eb = b.embedding;
  if (ea !== null && eb !== null && ea.length === eb.length) {
    let sum = 0;
    for (let i = 0; i < ea.length; i++) sum += (ea[i] as number) * (eb[i] as number);
    return sum;
  }
  if (a.dHash !== null && b.dHash !== null) return 1 - hamming64(a.dHash, b.dHash) / DHASH_BITS;
  return 0;
}

/** Cover order: higher cover score first; tie → earliest. */
export function compareCover(a: CarouselCandidate, b: CarouselCandidate): number {
  return coverScore(b) - coverScore(a) || a.order - b.order;
}

/** Best cover of a non-empty list (prd 3.7.2), or `undefined` for an empty one. */
export function pickCover<T extends CarouselCandidate>(
  candidates: ReadonlyArray<T>,
): T | undefined {
  let best: T | undefined;
  for (const c of candidates) if (best === undefined || compareCover(c, best) < 0) best = c;
  return best;
}

/**
 * Greedy MMR (prd 3.7.3): repeatedly takes `argmax(λ·quality − (1 − λ)·maxSim(c, selected))`
 * from `pool` until `count` more are picked or nothing is takeable. Exact score ties go to the
 * lower `tieRank` (seeded, prd 2.1). `canTake(c, picked)` filters candidates (per-chapter cap of
 * the summary, prd 3.7b.6); `picked` is everything selected so far, seed included.
 *
 * @param selected already selected candidates (at least the cover); not in `pool`
 * @returns the newly picked candidates in pick order
 */
export function mmrSelect<T extends CarouselCandidate>(
  selected: ReadonlyArray<T>,
  pool: ReadonlyArray<T>,
  count: number,
  canTake: (c: T, picked: ReadonlyArray<T>) => boolean = () => true,
): T[] {
  const maxSim = pool.map((c) =>
    selected.reduce((m, s) => Math.max(m, similarity(c, s)), -Infinity),
  );
  const taken = new Uint8Array(pool.length);
  const picked = [...selected];
  const result: T[] = [];
  while (result.length < count) {
    let best = -1;
    let bestScore = -Infinity;
    pool.forEach((c, i) => {
      if (taken[i] === 1 || !canTake(c, picked)) return;
      const score = MMR_LAMBDA * c.quality - (1 - MMR_LAMBDA) * (maxSim[i] ?? 0);
      const tie = best >= 0 && score === bestScore && c.tieRank < (pool[best] as T).tieRank;
      if (score > bestScore || tie) {
        best = i;
        bestScore = score;
      }
    });
    if (best < 0) break;
    const pick = pool[best] as T;
    taken[best] = 1;
    picked.push(pick);
    result.push(pick);
    pool.forEach((c, i) => {
      if (taken[i] === 0) maxSim[i] = Math.max(maxSim[i] ?? -Infinity, similarity(c, pick));
    });
  }
  return result;
}

/** Cover first, then the rest chronologically (prd 3.7.4, prd 3.7b.7). */
export function storyOrder<T extends CarouselCandidate>(cover: T, rest: ReadonlyArray<T>): T[] {
  return [cover, ...[...rest].sort((a, b) => a.order - b.order)];
}

/**
 * Chapter carousel (prd 3.7.1–3.7.4): `N = min(carouselSize, candidates)`; cover by cover score
 * (tie → earliest); the rest by greedy MMR; cover first, then chronological.
 *
 * @param candidates the chapter's candidates (kept photos minus uncleared suspects, prd 3.7.0)
 * @returns the slides in order (empty when there are no candidates)
 */
export function selectChapterCarousel<T extends CarouselCandidate>(
  candidates: ReadonlyArray<T>,
  carouselSize: number,
): T[] {
  const cover = pickCover(candidates);
  if (cover === undefined) return [];
  const n = Math.min(carouselSize, candidates.length);
  const rest = mmrSelect(
    [cover],
    candidates.filter((c) => c !== cover),
    n - 1,
  );
  return storyOrder(cover, rest);
}

/** An alternate: id, quality and capture order (tie-break). */
export type AlternateCandidate = Pick<CarouselCandidate, 'id' | 'quality' | 'order'>;

/**
 * Chapter alternates (prd 3.7.5): the given photos (kept photos not in the carousel + the
 * chapter's near-duplicates) sorted by quality desc, tie → earliest.
 */
export function rankAlternates(alternates: ReadonlyArray<AlternateCandidate>): string[] {
  return [...alternates]
    .sort((a, b) => b.quality - a.quality || a.order - b.order)
    .map((a) => a.id);
}
