/** Two photos at most this far apart in capture time are near-duplicate candidates (inclusive). */
export const NEAR_DUP_WINDOW_MS = 60_000; // prd 3.4.1
/** Embedding cosine at or above this makes a pair similar. */
export const NEAR_DUP_MIN_COSINE = 0.93; // prd 3.4.2
/** dHash Hamming distance at or below this makes a pair similar. */
export const NEAR_DUP_MAX_HAMMING = 16; // prd 3.4.2

/**
 * One photo considered for near-duplicate detection (prd 3.4). Videos are not candidates: the
 * caller passes only dated, non-excluded photos.
 */
export type NearDupCandidate = {
  readonly id: string;
  /** Capture instant, epoch ms UTC. */
  readonly capturedAt: number;
  /** 64-bit difference hash (prd 2.2), `0n..2^64−1`. */
  readonly dHash: bigint;
  /**
   * L2-normalized embedding (cosine = dot product) or `null` when missing. A dimension mismatch
   * between two candidates is treated as missing for that pair (dHash only).
   */
  readonly embedding: Float32Array | null;
  /** Quality score (prd 3.5), `qualityScore` from `quality/quality.ts`; higher is better. */
  readonly quality: number;
};

/** An item excluded as a near-duplicate of the group winner `duplicateOf` (prd 2.3, prd 3.4.4). */
export type NearDuplicate = {
  readonly itemId: string;
  readonly reason: 'near_duplicate';
  readonly duplicateOf: string;
};

/** A winner and its direct matches with at least two members (prd 3.4.3). */
export type NearDupGroup = {
  readonly winnerId: string;
  /** All members including the winner, chronological (`capturedAt`, tie → id). */
  readonly memberIds: ReadonlyArray<string>;
};

/** Result of {@link findNearDuplicates}. Every list is chronological (`capturedAt`, tie → id). */
export type NearDupResult = {
  /** Groups with ≥ 2 members. */
  readonly groups: ReadonlyArray<NearDupGroup>;
  /**
   * Excluded non-winners, each pointing to its group winner. Their ids are the chapter
   * `alternates` contribution (prd 3.4.4, prd 3.6.5).
   */
  readonly duplicates: ReadonlyArray<NearDuplicate>;
  /** Group winners and every photo without a similar neighbour. */
  readonly keptIds: ReadonlyArray<string>;
};

function compareChrono(a: NearDupCandidate, b: NearDupCandidate): number {
  return a.capturedAt - b.capturedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Winner order (prd 3.4.4): higher quality, then earlier `capturedAt`, then id. */
function compareWinner(a: NearDupCandidate, b: NearDupCandidate): number {
  return b.quality - a.quality || compareChrono(a, b);
}

/** Number of set bits of a uint32. */
function popcount32(x: number): number {
  let v = x - ((x >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24) & 0xff;
}

/** Hamming distance of two 64-bit hashes as unsigned 32-bit halves. */
function hamming64(loA: number, hiA: number, loB: number, hiB: number): number {
  return popcount32((loA ^ loB) >>> 0) + popcount32((hiA ^ hiB) >>> 0);
}

/** Dot product; `null` when either vector is missing or the dimensions differ. */
function cosine(a: Float32Array | null, b: Float32Array | null): number | null {
  if (a === null || b === null || a.length !== b.length) return null;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i] as number) * (b[i] as number);
  return sum;
}

/** Only a retained winner may suppress its direct neighbours within the capture window. */
export function findNearDuplicates(candidates: ReadonlyArray<NearDupCandidate>): NearDupResult {
  const sorted = [...candidates].sort(compareChrono);
  const lo = Uint32Array.from(sorted, (c) => Number(c.dHash & 0xffffffffn));
  const hi = Uint32Array.from(sorted, (c) => Number(c.dHash >> 32n));
  // The chronological index is stable throughout the quality-ordered sweep.
  const winnerOf = new Int32Array(sorted.length).fill(-1);
  for (const i of sorted.map((_, i) => i).sort((a, b) => compareWinner(sorted[a]!, sorted[b]!))) {
    const winner = sorted[i]!;
    if (winnerOf[i] !== -1) continue;
    winnerOf[i] = i;
    for (const step of [-1, 1]) {
      for (let j = i + step; j >= 0 && j < sorted.length; j += step) {
        const c = sorted[j]!;
        if (Math.abs(c.capturedAt - winner.capturedAt) > NEAR_DUP_WINDOW_MS) break;
        if (winnerOf[j] !== -1) continue;
        if (
          hamming64(lo[i]!, hi[i]!, lo[j]!, hi[j]!) <= NEAR_DUP_MAX_HAMMING ||
          (cosine(winner.embedding, c.embedding) ?? -Infinity) >= NEAR_DUP_MIN_COSINE
        )
          winnerOf[j] = i;
      }
    }
  }
  const components = new Map<string, string[]>();
  const keptIds: string[] = [];
  const duplicates: NearDuplicate[] = [];
  for (const [i, c] of sorted.entries()) {
    const of = sorted[winnerOf[i]!]!.id;
    const members = components.get(of);
    if (members) members.push(c.id);
    else components.set(of, [c.id]);
    if (of === c.id) keptIds.push(c.id);
    else duplicates.push({ itemId: c.id, reason: 'near_duplicate', duplicateOf: of });
  }
  const groups: NearDupGroup[] = [];
  for (const [winnerId, memberIds] of components)
    if (memberIds.length > 1) groups.push({ winnerId, memberIds });
  return { groups, duplicates, keptIds };
}
