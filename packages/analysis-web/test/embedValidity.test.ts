import { describe, expect, it } from 'vitest';

import { l2Normalize } from '../src/embedding/scoring';
import { checkEmbeddingValidity } from '../src/embedding/validity';
import { inputHashVector } from './mlHelpers';

function diverse(n: number, dim = 64): Float32Array[] {
  return Array.from({ length: n }, (_, i) =>
    l2Normalize(inputHashVector(Float32Array.from([i + 1]), dim)),
  );
}

describe('checkEmbeddingValidity', () => {
  it('accepts diverse vectors that match their references', () => {
    const v = diverse(5);

    const r = checkEmbeddingValidity(v, v);

    expect(r.degenerate).toBe(false);
    expect(r.reasons).toEqual([]);
    expect(r.minReferenceCos).toBeCloseTo(1, 6);
  });

  it('flags constant output when every image embeds the same', () => {
    const same = l2Normalize([1, 2, 3, 4]);

    const r = checkEmbeddingValidity([same, same, same, same, same]);

    expect(r.degenerate).toBe(true);
    expect(r.reasons.join()).toMatch(/median pair cos/);
    expect(r.reasons.join()).toMatch(/identical vectors/);
  });

  it('flags NaN output when a vector is not finite', () => {
    const [a, b] = diverse(2);
    const broken = Float32Array.from([NaN, 1, 0]);

    const r = checkEmbeddingValidity([a as Float32Array, b as Float32Array, broken]);

    expect(r.nonFinite).toBe(1);
    expect(r.degenerate).toBe(true);
  });

  it('flags a broken runtime when vectors are diverse but far from the references', () => {
    // T3: the WebGPU EP gave cos 0.23–0.49 to the reference
    const v = diverse(5);
    const refs = diverse(5).map((_, i) =>
      l2Normalize(inputHashVector(Float32Array.from([100 + i]), 64)),
    );

    const r = checkEmbeddingValidity(v, refs);

    expect(r.degenerate).toBe(true);
    expect(r.reasons.join()).toMatch(/reference/);
  });

  it('samples a fixed number of pairs deterministically when the set is large', () => {
    const v = diverse(200, 16);

    const a = checkEmbeddingValidity(v);
    const b = checkEmbeddingValidity(v);

    expect(a.pairCosMedian).toBe(b.pairCosMedian);
    expect(a.degenerate).toBe(false);
  });

  it('flags an empty set as degenerate', () => {
    expect(checkEmbeddingValidity([]).degenerate).toBe(true);
  });
});
