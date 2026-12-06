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

/** A connected component of similar photos with at least two members (prd 3.4.3). */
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

/** Disjoint-set forest with path compression and union by size. */
class UnionFind {
  private readonly parent: Int32Array;
  private readonly size: Int32Array;

  constructor(n: number) {
    this.parent = Int32Array.from({ length: n }, (_, i) => i);
    this.size = new Int32Array(n).fill(1);
  }

  find(x: number): number {
    let root = x;
    while (this.parent[root] !== root) root = this.parent[root] as number;
    let cur = x;
    while (cur !== root) {
      const next = this.parent[cur] as number;
      this.parent[cur] = root;
      cur = next;
    }
    return root;
  }

  union(a: number, b: number): void {
    let ra = this.find(a);
    let rb = this.find(b);
    if (ra === rb) return;
    if ((this.size[ra] as number) < (this.size[rb] as number)) [ra, rb] = [rb, ra];
    this.parent[rb] = ra;
    this.size[ra] = (this.size[ra] as number) + (this.size[rb] as number);
  }
}

/**
 * Links every similar pair within {@link NEAR_DUP_WINDOW_MS} of each other (prd 3.4.1–3.4.3).
 * `sorted` must be chronological; the window slides forward, so the cost is O(n·k) with k = photos
 * per minute. Pairs already in the same component are skipped; dHash is checked before the
 * (more expensive) embedding cosine.
 */
function linkSimilarPairs(sorted: ReadonlyArray<NearDupCandidate>): UnionFind {
  const n = sorted.length;
  const lo = new Uint32Array(n);
  const hi = new Uint32Array(n);
  sorted.forEach((c, i) => {
    lo[i] = Number(BigInt.asUintN(32, c.dHash));
    hi[i] = Number(BigInt.asUintN(32, c.dHash >> 32n));
  });
  const uf = new UnionFind(n);
  for (let i = 0; i < n; i++) {
    const a = sorted[i] as NearDupCandidate;
    for (let j = i + 1; j < n; j++) {
      const b = sorted[j] as NearDupCandidate;
      if (b.capturedAt - a.capturedAt > NEAR_DUP_WINDOW_MS) break; // prd 3.4.1 (inclusive)
      if (uf.find(i) === uf.find(j)) continue;
      const similar =
        hamming64(lo[i] as number, hi[i] as number, lo[j] as number, hi[j] as number) <=
          NEAR_DUP_MAX_HAMMING || // prd 3.4.2
        (cosine(a.embedding, b.embedding) ?? -Infinity) >= NEAR_DUP_MIN_COSINE; // prd 3.4.2
      if (similar) uf.union(i, j);
    }
  }
  return uf;
}

/**
 * Near-duplicates and bursts (prd 3.4): photos within 60 s of each other (inclusive) are similar
 * when `cosine(embedding) ≥ 0.93` or `hamming(dHash) ≤ 16` (dHash only when an embedding is
 * missing or the dimensions differ); groups are connected components of similar pairs, so chains
 * A~B~C form one group even if A and C are not similar. The winner of a group is the highest
 * `quality` (tie → earlier `capturedAt`, then id); the others become `near_duplicate` with
 * `duplicateOf` = winner. Pure: the input is not mutated and the result does not depend on the
 * input order.
 *
 * Preconditions (caller, T19): ids are unique (exact duplicates already removed, prd 3.1.4);
 * `capturedAt` and `quality` are finite. Cost is O(n·k·D) for k photos per 60 s window — fine
 * for real bursts (≈ 100 ms for 600 dissimilar photos in one minute at D = 512).
 */
export function findNearDuplicates(candidates: ReadonlyArray<NearDupCandidate>): NearDupResult {
  const sorted = [...candidates].sort(compareChrono);
  const uf = linkSimilarPairs(sorted);
  const components = new Map<number, NearDupCandidate[]>();
  sorted.forEach((c, i) => {
    const root = uf.find(i);
    const members = components.get(root);
    if (members) members.push(c);
    else components.set(root, [c]);
  });
  const winnerOf = new Map<string, string>();
  const groups: NearDupGroup[] = [];
  for (const members of components.values()) {
    if (members.length < 2) continue;
    const winner = members.reduce((best, c) => (compareWinner(c, best) < 0 ? c : best));
    groups.push({ winnerId: winner.id, memberIds: members.map((m) => m.id) });
    for (const m of members) if (m !== winner) winnerOf.set(m.id, winner.id);
  }
  const keptIds: string[] = [];
  const duplicates: NearDuplicate[] = [];
  for (const c of sorted) {
    const of = winnerOf.get(c.id);
    if (of === undefined) keptIds.push(c.id);
    else duplicates.push({ itemId: c.id, reason: 'near_duplicate', duplicateOf: of });
  }
  return { groups, duplicates, keptIds };
}
