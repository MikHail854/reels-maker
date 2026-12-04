import { SEED_MAX } from './constants';
import { AppError } from './types/errors';

/**
 * Seeded pseudo-random generator: each call returns the next number in [0, 1).
 * The only source of randomness allowed in core (reels-conventions §2).
 */
export type Rng = () => number;

/** True when `seed` is a valid uint32 (prd 2.1). */
export function isValidSeed(seed: number): boolean {
  return Number.isInteger(seed) && seed >= 0 && seed <= SEED_MAX;
}

/**
 * Creates a mulberry32 generator (canonical algorithm by Tommy Ettinger): same seed → same
 * sequence on every JS engine. The seed comes from `TripSettings.seed` (prd 2.1); picking a random
 * seed happens outside core.
 *
 * @param seed uint32
 * @throws AppError `E_INTERNAL` when `seed` is not a uint32 (programming error)
 */
export function mulberry32(seed: number): Rng {
  if (!isValidSeed(seed)) {
    throw new AppError('E_INTERNAL', 'mulberry32 seed must be a uint32', {
      details: { seed: String(seed) },
    });
  }
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Next integer in [0, maxExclusive), uniform up to float rounding.
 *
 * @param maxExclusive positive integer
 * @throws AppError `E_INTERNAL` when `maxExclusive` is not a positive safe integer
 */
export function nextInt(rng: Rng, maxExclusive: number): number {
  if (!Number.isSafeInteger(maxExclusive) || maxExclusive <= 0) {
    throw new AppError('E_INTERNAL', 'nextInt maxExclusive must be a positive integer', {
      details: { maxExclusive: String(maxExclusive) },
    });
  }
  return Math.floor(rng() * maxExclusive);
}

/**
 * Fisher–Yates shuffle. Returns a new array; `items` is not mutated.
 * Deterministic for a given generator state (used for seeded tie-breaks, prd 2.1).
 */
export function shuffle<T>(rng: Rng, items: ReadonlyArray<T>): T[] {
  const result = items.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = nextInt(rng, i + 1);
    const tmp = result[i] as T;
    result[i] = result[j] as T;
    result[j] = tmp;
  }
  return result;
}
