/** Seeded PRNG (mulberry32) so samples and synthetic images are reproducible. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic shuffle (copy) for a given seed. */
export function seededShuffle<T>(xs: readonly T[], seed: number): T[] {
  const rnd = mulberry32(seed);
  return xs
    .map((x) => ({ x, r: rnd() }))
    .sort((a, b) => a.r - b.r)
    .map((p) => p.x);
}
