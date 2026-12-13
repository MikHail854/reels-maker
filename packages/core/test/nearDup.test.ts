// eslint-disable-next-line no-restricted-imports -- micro-benchmark clock
import { performance } from 'node:perf_hooks';

import { describe, expect, it } from 'vitest';

import {
  findNearDuplicates,
  NEAR_DUP_MAX_HAMMING,
  NEAR_DUP_MIN_COSINE,
  NEAR_DUP_WINDOW_MS,
  type NearDupCandidate,
} from '../src/dedupe/nearDup';
import { mulberry32, nextInt, type Rng } from '../src/rng';
import { BASE_TIME_MS, embeddingWithCosine, unitVector } from './factories';

/** 64-bit hash with the lowest `n` bits set (Hamming distance `n` from `0n`). */
function lowBits(n: number): bigint {
  return (1n << BigInt(n)) - 1n;
}

/** Candidate at `BASE_TIME_MS + atSec`; default: dHash 0, no embedding, quality 0.5. */
function cand(
  id: string,
  atSec: number,
  overrides: Partial<NearDupCandidate> = {},
): NearDupCandidate {
  return {
    id,
    capturedAt: BASE_TIME_MS + atSec * 1000,
    dHash: 0n,
    embedding: null,
    quality: 0.5,
    ...overrides,
  };
}

/** Sorted member-id lists of the groups, for order-insensitive assertions. */
function groupIds(candidates: ReadonlyArray<NearDupCandidate>): string[][] {
  return findNearDuplicates(candidates).groups.map((g) => [...g.memberIds]);
}

describe('findNearDuplicates', () => {
  it('keeps the best-quality shot and links the others to it when a burst is similar', () => {
    // prd 3.4.3, prd 3.4.4
    const burst = [
      cand('a', 0, { quality: 0.4 }),
      cand('b', 1, { quality: 0.9 }),
      cand('c', 2, { quality: 0.6 }),
    ];

    const result = findNearDuplicates(burst);

    expect(result.groups).toEqual([{ winnerId: 'b', memberIds: ['a', 'b', 'c'] }]);
    expect(result.duplicates).toEqual([
      { itemId: 'a', reason: 'near_duplicate', duplicateOf: 'b' },
      { itemId: 'c', reason: 'near_duplicate', duplicateOf: 'b' },
    ]);
    expect(result.keptIds).toEqual(['b']);
  });

  it('returns empty lists when there are no candidates', () => {
    const result = findNearDuplicates([]);

    expect(result).toEqual({ groups: [], duplicates: [], keptIds: [] });
  });

  it('keeps every photo and forms no group when no pair is similar', () => {
    const photos = [
      cand('a', 0, { dHash: 0n }),
      cand('b', 10, { dHash: lowBits(32) }),
      cand('c', 20, { dHash: lowBits(32) << 32n }),
    ];

    const result = findNearDuplicates(photos);

    expect(result.groups).toEqual([]);
    expect(result.duplicates).toEqual([]);
    expect(result.keptIds).toEqual(['a', 'b', 'c']);
  });

  describe('transitive chains', () => {
    it('keeps C separate when A and C are not similar by hash', () => {
      // prd 3.4.3: direct matches; hamming(A,B)=12, hamming(B,C)=12, hamming(A,C)=24
      const photos = [
        cand('a', 0, { dHash: 0n }),
        cand('b', 5, { dHash: lowBits(12) }),
        cand('c', 10, { dHash: lowBits(24) }),
      ];

      expect(groupIds(photos)).toEqual([['a', 'b']]);
    });

    it('keeps C separate when A and C are more than 60 s apart', () => {
      // prd 3.4.1 + 3.4.3: A–B 50 s, B–C 50 s, A–C 100 s
      const photos = [cand('a', 0), cand('b', 50), cand('c', 100)];

      expect(groupIds(photos)).toEqual([['a', 'b']]);
    });

    it('avoids merging two chains through a bridge mixing hash and embedding similarity', () => {
      // prd 3.4.2 (either criterion) + 3.4.3
      const e = unitVector(0, 8);
      const photos = [
        cand('a', 0, { dHash: 0n, embedding: unitVector(3, 8) }),
        cand('b', 1, { dHash: lowBits(10), embedding: e }),
        cand('c', 2, { dHash: lowBits(40), embedding: embeddingWithCosine(e, 0.95) }),
        cand('d', 3, { dHash: lowBits(50), embedding: unitVector(5, 8) }),
      ];

      expect(groupIds(photos)).toEqual([
        ['a', 'b'],
        ['c', 'd'],
      ]);
    });
  });

  describe('time window', () => {
    it('pairs photos exactly 60 s apart', () => {
      // prd 3.4.1: Δ ≤ 60 000 ms inclusive
      const photos = [
        cand('a', 0),
        { ...cand('b', 0), capturedAt: BASE_TIME_MS + NEAR_DUP_WINDOW_MS },
      ];

      expect(groupIds(photos)).toEqual([['a', 'b']]);
    });

    it('does not pair identical photos 60 001 ms apart', () => {
      // prd 3.4.1
      const photos = [
        cand('a', 0),
        { ...cand('b', 0), capturedAt: BASE_TIME_MS + NEAR_DUP_WINDOW_MS + 1 },
      ];

      expect(groupIds(photos)).toEqual([]);
    });
  });

  describe('dHash similarity', () => {
    it('pairs photos at Hamming distance 16', () => {
      // prd 3.4.2: hamming ≤ 16
      const photos = [cand('a', 0), cand('b', 1, { dHash: lowBits(NEAR_DUP_MAX_HAMMING) })];

      expect(groupIds(photos)).toEqual([['a', 'b']]);
    });

    it('does not pair photos at Hamming distance 17', () => {
      // prd 3.4.2
      const photos = [cand('a', 0), cand('b', 1, { dHash: lowBits(NEAR_DUP_MAX_HAMMING + 1) })];

      expect(groupIds(photos)).toEqual([]);
    });

    it('counts differing bits in both 32-bit halves of the hash', () => {
      // prd 3.4.2: 8 low + 9 high bits = 17
      const photos = [cand('a', 0), cand('b', 1, { dHash: lowBits(8) | (lowBits(9) << 55n) })];

      expect(groupIds(photos)).toEqual([]);
    });

    it('pairs photos whose hashes differ in 16 high bits only', () => {
      // prd 3.4.2
      const top = (1n << 64n) - 1n;
      const photos = [
        cand('a', 0, { dHash: top }),
        cand('b', 1, { dHash: top ^ (lowBits(16) << 48n) }),
      ];

      expect(groupIds(photos)).toEqual([['a', 'b']]);
    });
  });

  describe('embedding similarity', () => {
    const far = lowBits(40);
    const base = unitVector(0, 8);

    it('pairs photos with cosine exactly 0.93 when hashes differ', () => {
      // prd 3.4.2: cosine ≥ 0.93
      const photos = [
        cand('a', 0, { embedding: base }),
        cand('b', 1, { dHash: far, embedding: embeddingWithCosine(base, NEAR_DUP_MIN_COSINE) }),
      ];

      expect(groupIds(photos)).toEqual([['a', 'b']]);
    });

    it('does not pair photos with cosine 0.929 when hashes differ', () => {
      // prd 3.4.2
      const photos = [
        cand('a', 0, { embedding: base }),
        cand('b', 1, { dHash: far, embedding: embeddingWithCosine(base, 0.929) }),
      ];

      expect(groupIds(photos)).toEqual([]);
    });

    it('pairs photos by hash when the embeddings are dissimilar', () => {
      // prd 3.4.2: "or"
      const photos = [
        cand('a', 0, { embedding: base }),
        cand('b', 1, { dHash: lowBits(5), embedding: unitVector(1, 8) }),
      ];

      expect(groupIds(photos)).toEqual([['a', 'b']]);
    });
  });

  describe('dHash-only fallback', () => {
    const base = unitVector(0, 8);

    it.each([
      ['left', null, base],
      ['right', base, null],
      ['both', null, null],
    ] as const)('pairs by hash ≤ 16 when the %s embedding is missing', (_side, ea, eb) => {
      // prd 3.4.2: embeddings missing → dHash only
      const photos = [
        cand('a', 0, { embedding: ea }),
        cand('b', 1, { dHash: lowBits(16), embedding: eb }),
      ];

      expect(groupIds(photos)).toEqual([['a', 'b']]);
    });

    it.each([
      ['left', null, base],
      ['right', base, null],
    ] as const)('does not pair by hash 17 when the %s embedding is missing', (_side, ea, eb) => {
      // prd 3.4.2
      const photos = [
        cand('a', 0, { embedding: ea }),
        cand('b', 1, { dHash: lowBits(17), embedding: eb }),
      ];

      expect(groupIds(photos)).toEqual([]);
    });

    it('treats embeddings of different dimensions as missing', () => {
      // design: dimension mismatch → dHash only (vectors would be identical on a prefix)
      const photos = [
        cand('a', 0, { embedding: unitVector(0, 8) }),
        cand('b', 1, { dHash: lowBits(17), embedding: unitVector(0, 16) }),
      ];

      expect(groupIds(photos)).toEqual([]);
    });
  });

  describe('winner tie-break', () => {
    it('picks the earlier photo when quality ties', () => {
      // prd 3.4.4 + deterministic tie-break
      const photos = [cand('late', 5), cand('early', 2)];

      expect(findNearDuplicates(photos).groups).toEqual([
        { winnerId: 'early', memberIds: ['early', 'late'] },
      ]);
    });

    it('picks the smaller id when quality and capturedAt tie', () => {
      const photos = [cand('y', 3), cand('x', 3)];

      expect(findNearDuplicates(photos).groups).toEqual([{ winnerId: 'x', memberIds: ['x', 'y'] }]);
    });
  });

  it('returns the same result regardless of input order', () => {
    const photos = [
      cand('a', 0, { quality: 0.3 }),
      cand('b', 1, { quality: 0.8 }),
      cand('c', 100, { dHash: lowBits(40), quality: 0.2 }),
      cand('d', 101, { dHash: lowBits(41), quality: 0.2 }),
      cand('e', 300, { dHash: lowBits(30) << 20n }),
    ];

    const forward = findNearDuplicates(photos);
    const backward = findNearDuplicates([...photos].reverse());

    expect(backward).toEqual(forward);
    expect(forward.groups).toEqual([
      { winnerId: 'b', memberIds: ['a', 'b'] },
      { winnerId: 'c', memberIds: ['c', 'd'] },
    ]);
    expect(forward.keptIds).toEqual(['b', 'c', 'e']);
  });

  it('does not mutate the input array', () => {
    const photos = [cand('b', 5), cand('a', 0)];
    const snapshot = [...photos];

    findNearDuplicates(photos);

    expect(photos).toEqual(snapshot);
  });

  describe('performance', () => {
    const DIM = 512;
    const ITEMS = 3000;

    function randomUnit(rng: Rng): Float32Array {
      const v = Float32Array.from({ length: DIM }, () => rng() * 2 - 1);
      const norm = Math.hypot(...v);
      return v.map((x) => x / norm);
    }

    /** Embedding near `base` (cosine ≈ 0.97). */
    function jitter(rng: Rng, base: Float32Array): Float32Array {
      const v = base.map((x) => x + (rng() * 2 - 1) * 0.019);
      const norm = Math.hypot(...v);
      return v.map((x) => x / norm);
    }

    function randomHash(rng: Rng): bigint {
      return (BigInt(nextInt(rng, 2 ** 32)) << 32n) | BigInt(nextInt(rng, 2 ** 32));
    }

    function hamming(a: bigint, b: bigint): number {
      return [...(a ^ b).toString(2)].filter((bit) => bit === '1').length;
    }

    /** Random hash farther than the threshold from every hash in `recent` (rejection sampling). */
    function distinctHash(rng: Rng, recent: ReadonlyArray<NearDupCandidate>): bigint {
      for (;;) {
        const h = randomHash(rng);
        if (recent.every((p) => hamming(p.dHash, h) > NEAR_DUP_MAX_HAMMING)) return h;
      }
    }

    /**
     * A trip of bursts of 1–5 photos 1 s apart, ~20 s between bursts; every photo has its own
     * random dHash far from its recent neighbours (≥ 60 s back), so burst members are linked only by the 512-dim embedding (worst case: every
     * pair in the window computes a dot product).
     */
    function makeTrip(seed: number): { photos: NearDupCandidate[]; burstSizes: number[] } {
      const rng = mulberry32(seed);
      const photos: NearDupCandidate[] = [];
      const burstSizes: number[] = [];
      let atMs = BASE_TIME_MS;
      while (photos.length < ITEMS) {
        const size = Math.min(1 + nextInt(rng, 5), ITEMS - photos.length);
        const scene = randomUnit(rng);
        for (let k = 0; k < size; k++) {
          photos.push({
            id: `p${String(photos.length).padStart(4, '0')}`,
            capturedAt: atMs + k * 1000,
            dHash: distinctHash(rng, photos.slice(-20)),
            embedding: jitter(rng, scene),
            quality: rng(),
          });
        }
        burstSizes.push(size);
        atMs += 15_000 + nextInt(rng, 10_000);
      }
      return { photos, burstSizes };
    }

    it('groups 3000 photos with 512-dim embeddings in under 200 ms', () => {
      const { photos, burstSizes } = makeTrip(7);
      findNearDuplicates(photos); // warm-up (JIT)

      const start = performance.now();
      const result = findNearDuplicates(photos);
      const elapsedMs = performance.now() - start;

      expect(elapsedMs).toBeLessThan(200);
      expect(result.groups).toHaveLength(burstSizes.filter((s) => s >= 2).length);
      expect(result.keptIds.length).toBeGreaterThanOrEqual(burstSizes.length);
      const byId = new Map(photos.map((p) => [p.id, p]));
      for (const d of result.duplicates) {
        const pair = [byId.get(d.itemId)!, byId.get(d.duplicateOf)!];
        expect(findNearDuplicates(pair).keptIds).toEqual([d.duplicateOf]);
      }
    });
  });
});
