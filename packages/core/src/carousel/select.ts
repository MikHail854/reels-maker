/**
 * Chapter carousel selection (prd 3.7): cover, greedy MMR for variety, slide order (strong start,
 * strong second slide, prd 3.16.6, see `./order`) and alternates, with subject-kind penalties and
 * quotas (prd 3.15.3).
 * Works on ids + scores only; slides (framing, color) are built by the caller.
 */
import {
  allOf,
  type CanTake,
  CHAPTER_PEOPLE_MIN,
  CHAPTER_PEOPLE_MIN_POOL,
  chapterKindCaps,
  type KindCaps,
  kindCapFilter,
  type SubjectKind,
} from '../quality/subject';
import { orderFromCover } from './order';

/** Weight of the per-trip `aestheticNorm` in the cover score. */
export const COVER_WEIGHT_AESTHETIC = 0.35; // prd 3.7.2, 3.15.4
/** Weight of `quality` in the cover score. */
export const COVER_WEIGHT_QUALITY = 0.65; // prd 3.7.2, 3.15.4
/** MMR trade-off λ between quality and novelty: `λ·quality − (1 − λ)·maxSim`. */
export const MMR_LAMBDA = 0.6; // prd 3.7.3, prd 3.7b.6
/** Bits of a dHash (similarity fallback `1 − hamming / 64`). */
const DHASH_BITS = 64; // prd 3.7.3
/**
 * A candidate whose embedding cosine to any chosen slide is at or above this is skipped as a
 * near-identical slide, whatever the capture-time gap. Initial value; calibrated on trip A.
 */
export const SLIDE_MAX_SIMILARITY = 0.88; // prd 3.16.2
/** Without embeddings: a candidate within this dHash Hamming distance of a slide is skipped. */
export const SLIDE_MAX_HAMMING = 12; // prd 3.16.2
/**
 * Percentile of the trip's carousel-candidate strengths (cover scores) a photo must reach to be a
 * chapter slide (`F_chapter`). Calibrated on trip A (see planning.md).
 */
export const CHAPTER_FLOOR_PERCENTILE = 0.5; // prd 3.16.5
/** Percentile of the same strengths a photo must reach to be a summary slide (`F_summary`). */
export const SUMMARY_FLOOR_PERCENTILE = 0.9; // prd 3.16.5
/** A chapter carousel with fewer slides is dropped (`carousel = null`); summary fallback size. */
export const CAROUSEL_MIN_SLIDES = 3; // prd 3.16.5

/** A photo that may become a slide, with everything selection needs. */
export type CarouselCandidate = {
  readonly id: string;
  /** Position in the trip's capture order (0 = earliest); "earliest" and "chronological" use it. */
  readonly order: number;
  /** Quality 0..1 (prd 3.5). */
  readonly quality: number;
  /** Quality computed with the aesthetic metric omitted. */
  readonly nonAestheticQuality?: number;
  /**
   * `aestheticNorm` 0..1 — percentile rank of the raw score within the trip (prd 3.15.4) — or
   * `null` when the model was unavailable (prd 3.2.6).
   */
  readonly aesthetic: number | null;
  /** L2-normalized embedding or `null`. */
  readonly embedding: Float32Array | null;
  /** 64-bit dHash or `null` when the item has no features. */
  readonly dHash: bigint | null;
  /**
   * Normalized colour histogram (prd 3.2.1, `ItemFeatures.hist`) or `null` when the item has no
   * features; used by the slide order's colour flow (prd 3.16.6).
   */
  readonly hist: Float32Array | null;
  /** Seeded tie-break rank (lower wins exact MMR score ties); unique per candidate. */
  readonly tieRank: number;
  /** Subject kind (prd 3.15.3), `null` when unknown. */
  readonly kind: SubjectKind | null;
  /** Penalty factor of `kind` (prd 3.15.3), 0..1; 1 when `kind` is `null`. */
  readonly kindFactor: number;
};

/** Inputs of {@link coverScore}; `kindFactor` defaults to 1 (no penalty). */
export type CoverInput = Pick<
  CarouselCandidate,
  'quality' | 'aesthetic' | 'nonAestheticQuality'
> & {
  readonly kindFactor?: number;
};

/**
 * Cover score 0..1 (prd 3.7.2, prd 3.15.3, prd 3.15.4):
 * `(0.35·aestheticNorm + 0.65·quality) · kindFactor`; without aesthetic `quality · kindFactor`.
 */
export function coverScore(c: CoverInput): number {
  const base =
    c.aesthetic === null
      ? c.quality
      : COVER_WEIGHT_AESTHETIC * c.aesthetic +
        COVER_WEIGHT_QUALITY * (c.nonAestheticQuality ?? c.quality);
  return base * (c.kindFactor ?? 1);
}

/**
 * Quality floor (prd 3.16.5): nearest-rank percentile `p` (0..1) of `strengths` (cover scores
 * 0..1) — sorted ascending, `sorted[min(n − 1, floor(p · n))]`; `null` (no floor) when empty.
 */
export function strengthFloor(strengths: ReadonlyArray<number>, p: number): number | null {
  if (strengths.length === 0) return null;
  const sorted = [...strengths].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? null;
}

/**
 * Candidates at or above the quality floor (prd 3.16.5): `coverScore(c) ≥ floor`; all of them
 * when `floor` is `null`.
 */
export function aboveFloor<T extends CarouselCandidate>(
  candidates: ReadonlyArray<T>,
  floor: number | null,
): T[] {
  return floor === null ? [...candidates] : candidates.filter((c) => coverScore(c) >= floor);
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
 * same dimension, else `1 − hamming(dHash) / 64`, else 0.5 (unknown).
 */
export function similarity(a: CarouselCandidate, b: CarouselCandidate): number {
  return slideSimilarity(a, b).sim;
}

/**
 * MMR similarity (prd 3.7.3) and the near-identical verdict (prd 3.16.2) from one comparison, so
 * selection computes each embedding dot product once.
 */
function slideSimilarity(
  a: CarouselCandidate,
  b: CarouselCandidate,
): { readonly sim: number; readonly tooSimilar: boolean } {
  const cos = embeddingCosine(a, b);
  if (cos !== null) return { sim: cos, tooSimilar: cos >= SLIDE_MAX_SIMILARITY };
  if (a.dHash !== null && b.dHash !== null) {
    const h = hamming64(a.dHash, b.dHash);
    return { sim: 1 - h / DHASH_BITS, tooSimilar: h <= SLIDE_MAX_HAMMING };
  }
  return { sim: 0.5, tooSimilar: false };
}

/** Cosine of two L2-normalized embeddings, `null` when either is missing or dimensions differ. */
function embeddingCosine(a: CarouselCandidate, b: CarouselCandidate): number | null {
  const ea = a.embedding;
  const eb = b.embedding;
  if (ea === null || eb === null || ea.length !== eb.length) return null;
  let sum = 0;
  for (let i = 0; i < ea.length; i++) sum += (ea[i] as number) * (eb[i] as number);
  return sum;
}

/**
 * Near-identical slides (prd 3.16.2): `cosine(embedding) ≥ SLIDE_MAX_SIMILARITY` when both have
 * embeddings of the same dimension, else `hamming(dHash) ≤ SLIDE_MAX_HAMMING`, else `false`.
 * No capture-time window (unlike near-dup grouping, prd 3.4).
 */
export function tooSimilarSlides(a: CarouselCandidate, b: CarouselCandidate): boolean {
  return slideSimilarity(a, b).tooSimilar;
}

/** `true` when `c` is not near-identical to any of `slides` (prd 3.16.2). */
export function distinctFromSlides(
  c: CarouselCandidate,
  slides: ReadonlyArray<CarouselCandidate>,
): boolean {
  return !slides.some((s) => tooSimilarSlides(c, s));
}

/** Cover order: higher cover score first; tie → earliest. */
export function compareCover(a: CarouselCandidate, b: CarouselCandidate): number {
  return coverScore(b) - coverScore(a) || a.order - b.order;
}

/**
 * Best cover of a non-empty list by the kind-weighted cover score (prd 3.7.2, prd 3.15.3), or
 * `undefined` for an empty one.
 */
export function pickCover<T extends CarouselCandidate>(
  candidates: ReadonlyArray<T>,
): T | undefined {
  let best: T | undefined;
  for (const c of candidates) if (best === undefined || compareCover(c, best) < 0) best = c;
  return best;
}

/**
 * Greedy MMR (prd 3.7.3, prd 3.15.3): repeatedly takes
 * `argmax(λ·quality·kindFactor − (1 − λ)·maxSim(c, selected))` from `pool` until `count` more are
 * picked or nothing is takeable. Exact score ties go to the lower `tieRank` (seeded, prd 2.1).
 * A candidate near-identical to any picked one is never taken (prd 3.16.2, {@link tooSimilarSlides}).
 * `canTake(c, picked)` filters candidates further (per-chapter cap of the summary, prd 3.7b.6);
 * `picked` is everything selected so far, seed included.
 *
 * @param selected already selected candidates (at least the cover); not in `pool`
 * @returns the newly picked candidates in pick order
 */
export function mmrSelect<T extends CarouselCandidate>(
  selected: ReadonlyArray<T>,
  pool: ReadonlyArray<T>,
  count: number,
  canTake: CanTake<T> = () => true,
): T[] {
  const maxSim = pool.map(() => -Infinity);
  // taken: 0 = free, 1 = picked, 2 = near-identical to a picked one (prd 3.16.2)
  const taken = new Uint8Array(pool.length);
  const observe = (pick: CarouselCandidate) => {
    pool.forEach((c, i) => {
      if (taken[i] !== 0) return;
      const { sim, tooSimilar } = slideSimilarity(c, pick);
      if (tooSimilar) taken[i] = 2;
      else maxSim[i] = Math.max(maxSim[i] ?? -Infinity, sim);
    });
  };
  selected.forEach(observe);
  const picked = [...selected];
  const result: T[] = [];
  while (result.length < count) {
    const lambda = picked.length < 3 ? 0.8 : picked.length < 6 ? 0.7 : MMR_LAMBDA;
    let best = -1;
    let bestScore = -Infinity;
    pool.forEach((c, i) => {
      if (taken[i] !== 0 || !canTake(c, picked)) return;
      const score = lambda * c.quality * c.kindFactor - (1 - lambda) * (maxSim[i] ?? 0);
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
    observe(pick);
  }
  return result;
}

/**
 * MMR with kind caps and fallback (prd 3.15.3): picks up to `count` from `pool` honouring both
 * `canTake` and `caps` (`selected` counts toward the caps); when that leaves the result short and
 * over-cap candidates remain, the rest is filled by MMR honouring `canTake` only.
 *
 * @returns the newly picked candidates in pick order
 */
export function mmrSelectCapped<T extends CarouselCandidate>(
  selected: ReadonlyArray<T>,
  pool: ReadonlyArray<T>,
  count: number,
  caps: KindCaps,
  canTake: CanTake<T> = () => true,
): T[] {
  const capped = mmrSelect(selected, pool, count, allOf(canTake, kindCapFilter<T>(caps)));
  if (capped.length >= count) return capped;
  const taken = new Set<T>(capped);
  const extra = mmrSelect(
    [...selected, ...capped],
    pool.filter((c) => !taken.has(c)),
    count - capped.length,
    canTake,
  );
  return [...capped, ...extra];
}

/** Lowest cover score first; tie → latest (reverse of {@link compareCover}). */
function weakestFirst(a: CarouselCandidate, b: CarouselCandidate): number {
  return compareCover(b, a);
}

/**
 * People minimum (prd 3.15.3): while `[cover, ...rest]` has fewer than `min` `people` slides,
 * replaces the non-cover, non-people slide with the lowest cover score (tie → latest) by the best
 * not-yet-selected `people` candidate by cover score (tie → earliest) that passes `canTake`
 * against the remaining slides; when `canTake` blocks them all, the best one is used anyway.
 * A `people` candidate near-identical to a remaining slide is never used (prd 3.16.2).
 * Stops when there is nothing left to swap.
 *
 * @returns the new non-cover slides (unordered)
 */
export function ensurePeople<T extends CarouselCandidate>(
  cover: T,
  rest: ReadonlyArray<T>,
  candidates: ReadonlyArray<T>,
  min: number,
  canTake: CanTake<T> = () => true,
): T[] {
  const slides = [...rest];
  const count = () => [cover, ...slides].filter((c) => c.kind === 'people').length;
  while (count() < min) {
    const victim = slides.filter((c) => c.kind !== 'people').sort(weakestFirst)[0];
    if (victim === undefined) break;
    const inSlides = new Set<T>([cover, ...slides]);
    const others = [cover, ...slides.filter((c) => c !== victim)];
    const people = candidates
      .filter((c) => c.kind === 'people' && !inSlides.has(c) && distinctFromSlides(c, others))
      .sort(compareCover);
    if (people[0] === undefined) break;
    const pick = people.find((c) => canTake(c, others)) ?? people[0];
    slides[slides.indexOf(victim)] = pick;
  }
  return slides;
}

/**
 * Chapter carousel (prd 3.16.5, prd 3.7.2–3.7.3, prd 3.15.3, prd 3.16.6): only candidates with
 * `coverScore ≥ floor` (`F_chapter`) are eligible; `N = min(carouselSize, eligible)`
 * (`carouselSize` is a maximum); cover by the kind-weighted cover score (tie → earliest); the rest
 * by greedy MMR with kind caps (food `ceil(N / 4)`, utility 1; filled ignoring the caps when
 * short); at least 2 `people` slides when ≥ 2 eligible candidates are `people` and N ≥ 3 (never a
 * below-floor one); no slide near-identical to another (prd 3.16.2: the carousel is shorter than
 * N when too few distinct candidates remain); order = strong start, strong second slide
 * (prd 3.16.6: cover first, slot 2 the strongest of the other people/scene group, the rest by
 * strength / contrast / colour flow, weaker slides last, see `orderFromCover`). Dropping a
 * carousel shorter than {@link CAROUSEL_MIN_SLIDES} is the caller's job.
 *
 * @param candidates the chapter's candidates (kept photos minus uncleared suspects, prd 3.7.0)
 * @param floor `F_chapter` (see {@link strengthFloor}); `null` = no floor
 * @returns the slides in order (empty when no candidate is eligible)
 */
export function selectChapterCarousel<T extends CarouselCandidate>(
  candidates: ReadonlyArray<T>,
  carouselSize: number,
  floor: number | null = null,
): T[] {
  const eligible = aboveFloor(candidates, floor); // prd 3.16.5
  const cover = pickCover(eligible);
  if (cover === undefined) return [];
  const n = Math.min(carouselSize, eligible.length);
  const rest = mmrSelectCapped(
    [cover],
    eligible.filter((c) => c !== cover),
    n - 1,
    chapterKindCaps(n),
  );
  const people = eligible.filter((c) => c.kind === 'people').length;
  const min = people >= CHAPTER_PEOPLE_MIN_POOL && n >= 3 ? CHAPTER_PEOPLE_MIN : 0; // prd 3.15.3
  return orderFromCover(cover, ensurePeople(cover, rest, eligible, min)); // prd 3.16.6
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
