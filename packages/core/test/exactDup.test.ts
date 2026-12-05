import { describe, expect, it } from 'vitest';

import {
  type ExactDupCandidate,
  findExactDuplicates,
  idsWithSharedSize,
} from '../src/dedupe/exactDup';

function cand(overrides: Partial<ExactDupCandidate> & { id: string }): ExactDupCandidate {
  return {
    sizeBytes: 1000,
    headTailHash: 'h1',
    capturedAt: 1_000,
    relativePath: `trip/${overrides.id}.jpg`,
    ...overrides,
  };
}

describe('findExactDuplicates', () => {
  it('keeps the earliest capturedAt and marks the copies when size and hash match', () => {
    // prd 3.1.4
    const files = [
      cand({ id: 'b', capturedAt: 2_000 }),
      cand({ id: 'a', capturedAt: 1_000 }),
      cand({ id: 'c', capturedAt: 3_000 }),
    ];

    const result = findExactDuplicates(files);

    expect(result.keptIds).toEqual(['a']);
    expect(result.duplicates).toEqual([
      { itemId: 'b', reason: 'exact_duplicate', duplicateOf: 'a' },
      { itemId: 'c', reason: 'exact_duplicate', duplicateOf: 'a' },
    ]);
  });

  it('keeps the shortest path when capturedAt ties', () => {
    // prd 3.1.4 tie-break
    const files = [
      cand({ id: 'long', relativePath: 'trip/backup/copy/IMG_1.jpg' }),
      cand({ id: 'short', relativePath: 'trip/IMG_1.jpg' }),
    ];

    const result = findExactDuplicates(files);

    expect(result.keptIds).toEqual(['short']);
    expect(result.duplicates).toEqual([
      { itemId: 'long', reason: 'exact_duplicate', duplicateOf: 'short' },
    ]);
  });

  it('breaks full ties by path then id deterministically', () => {
    // prd 3.1.4: tie → shortest path (then id, for determinism)
    const files = [
      cand({ id: 'z', relativePath: 'b/x.jpg' }),
      cand({ id: 'y', relativePath: 'a/x.jpg' }),
      cand({ id: 'x2', relativePath: 'a/x.jpg' }),
    ];

    const result = findExactDuplicates(files);

    expect(result.keptIds).toEqual(['x2']);
  });

  it('keeps files apart when the hash differs at equal size', () => {
    // prd 3.1.4: duplicate = same size AND same hash
    const files = [cand({ id: 'a', headTailHash: 'h1' }), cand({ id: 'b', headTailHash: 'h2' })];

    const result = findExactDuplicates(files);

    expect(result.keptIds).toEqual(['a', 'b']);
    expect(result.duplicates).toEqual([]);
  });

  it('keeps files apart when the size differs at equal hash', () => {
    // prd 3.1.4
    const files = [cand({ id: 'a', sizeBytes: 10 }), cand({ id: 'b', sizeBytes: 11 })];

    const result = findExactDuplicates(files);

    expect(result.duplicates).toEqual([]);
  });

  it('returns kept ids in input order across groups', () => {
    const files = [
      cand({ id: 'u1', headTailHash: 'u1' }),
      cand({ id: 'g2', headTailHash: 'g', capturedAt: 5 }),
      cand({ id: 'g1', headTailHash: 'g', capturedAt: 1 }),
      cand({ id: 'u2', headTailHash: 'u2' }),
    ];

    const result = findExactDuplicates(files);

    expect(result.keptIds).toEqual(['u1', 'g1', 'u2']);
  });
});

describe('idsWithSharedSize', () => {
  it('returns only files whose size occurs more than once', () => {
    const files = [
      { id: 'a', sizeBytes: 1 },
      { id: 'b', sizeBytes: 2 },
      { id: 'c', sizeBytes: 1 },
    ];

    expect(idsWithSharedSize(files)).toEqual(['a', 'c']);
  });
});
