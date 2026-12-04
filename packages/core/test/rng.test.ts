import { describe, expect, it } from 'vitest';

import { isValidSeed, mulberry32, nextInt, shuffle } from '../src/index';

function take(seed: number, count: number): number[] {
  const rng = mulberry32(seed);
  return Array.from({ length: count }, () => rng());
}

describe('mulberry32', () => {
  // prd 2.1 (seed → deterministic tie-breaks)
  it('returns the same sequence when created twice with the same seed', () => {
    expect(take(12345, 100)).toEqual(take(12345, 100));
  });

  // Reference values of the canonical mulberry32 (Tommy Ettinger).
  it('matches the canonical reference values when seeded with 0', () => {
    expect(take(0, 3)).toEqual([0.26642920868471265, 0.0003297457005828619, 0.2232720274478197]);
  });

  it('matches the canonical reference values when seeded with 1', () => {
    expect(take(1, 3)).toEqual([0.6270739405881613, 0.002735721180215478, 0.5274470399599522]);
  });

  it('matches the canonical reference values when seeded with 42', () => {
    expect(take(42, 3)).toEqual([0.6011037519201636, 0.44829055899754167, 0.8524657934904099]);
  });

  it('returns values in [0, 1) when drawing many numbers', () => {
    const values = take(0xffff_ffff, 10_000);

    expect(values.every((v) => v >= 0 && v < 1)).toBe(true);
  });

  it('returns different sequences when seeds differ', () => {
    expect(take(1, 5)).not.toEqual(take(2, 5));
  });

  // prd 2.1: seed is a uint32
  it.each([-1, 2 ** 32, 1.5, Number.NaN])('throws E_INTERNAL when the seed is %s', (seed) => {
    expect(() => mulberry32(seed)).toThrow(expect.objectContaining({ code: 'E_INTERNAL' }));
  });
});

describe('isValidSeed', () => {
  // prd 2.1
  it.each([0, 2 ** 32 - 1])('accepts the seed when it is the uint32 bound %i', (seed) => {
    expect(isValidSeed(seed)).toBe(true);
  });

  // prd 2.1
  it('rejects the seed when it is outside uint32', () => {
    expect(isValidSeed(2 ** 32)).toBe(false);
  });
});

describe('nextInt', () => {
  it('returns integers in [0, max) covering every value when drawing many numbers', () => {
    const rng = mulberry32(7);

    const values = Array.from({ length: 1000 }, () => nextInt(rng, 6));

    expect(values.every((v) => Number.isInteger(v) && v >= 0 && v < 6)).toBe(true);
    expect(new Set(values).size).toBe(6);
  });

  it('returns 0 when max is 1', () => {
    expect(nextInt(mulberry32(3), 1)).toBe(0);
  });

  it.each([0, -3, 2.5])('throws AppError E_INTERNAL when max is %s', (max) => {
    const rng = mulberry32(3);

    expect(() => nextInt(rng, max)).toThrow(expect.objectContaining({ code: 'E_INTERNAL' }));
  });
});

describe('shuffle', () => {
  const input = Object.freeze(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);

  it('returns a permutation of the input when shuffling', () => {
    const result = shuffle(mulberry32(1), input);

    expect([...result].sort()).toEqual([...input]);
  });

  it('returns the same order when the seed is the same', () => {
    expect(shuffle(mulberry32(9), input)).toEqual(shuffle(mulberry32(9), input));
  });

  it('changes the order when the seed differs', () => {
    expect(shuffle(mulberry32(1), input)).not.toEqual(shuffle(mulberry32(2), input));
  });

  it('does not mutate the input when shuffling', () => {
    const mutable = ['a', 'b', 'c'];

    const result = shuffle(mulberry32(1), mutable);

    expect(mutable).toEqual(['a', 'b', 'c']);
    expect(result).not.toBe(mutable);
  });

  it('returns an empty array when the input is empty', () => {
    expect(shuffle(mulberry32(1), [])).toEqual([]);
  });
});
