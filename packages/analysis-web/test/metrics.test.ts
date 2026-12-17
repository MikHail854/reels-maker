import { AppError, HIST_BINS, LUMA_WEIGHTS, TONE_HIST_BINS } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import {
  CLIP_HIGH_LUMA,
  CLIP_LOW_LUMA,
  colorfulness,
  DHASH_HEIGHT,
  DHASH_WIDTH,
  dHash,
  exposure,
  hist64,
  LUMA_B,
  LUMA_G,
  LUMA_R,
  type RgbaImage,
  sharpness,
  SHARPNESS_TILE_GRID,
  sharpnessTileMax,
  tier1Metrics,
  tier2Metrics,
  tone,
  TONE_MID_LUMA_MAX,
  TONE_MID_LUMA_MIN,
} from '../src/metrics';

// --- synthetic images ---

type Rgb = readonly [number, number, number];

function image(width: number, height: number, pixel: (x: number, y: number) => Rgb): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y);
      data.set([r, g, b, 255], (y * width + x) * 4);
    }
  }
  return { data, width, height };
}

const solid = (rgb: Rgb, size = 32): RgbaImage => image(size, size, () => rgb);
const gray = (v: number, size = 32): RgbaImage => solid([v, v, v], size);
const solidSized = (v: number): RgbaImage => image(DHASH_WIDTH, DHASH_HEIGHT, () => [v, v, v]);
const checkerboard = (size = 32): RgbaImage =>
  image(size, size, (x, y) => ((x + y) % 2 === 0 ? [0, 0, 0] : [255, 255, 255]));

/** Deterministic LCG in 0..1. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;
    return s / 0x1_0000_0000;
  };
}

/** Gray noise in `lo..hi`. */
function noise(width: number, height: number, seed: number, lo = 30, hi = 200): RgbaImage {
  const next = rng(seed);
  return image(width, height, () => {
    const v = Math.round(lo + next() * (hi - lo));
    return [v, v, v];
  });
}

function mapPixels(img: RgbaImage, f: (v: number) => number): RgbaImage {
  const data = Uint8ClampedArray.from(img.data, (v, i) => (i % 4 === 3 ? v : f(v)));
  return { ...img, data };
}

/** 3×3 box blur (edges clamped). */
function boxBlur(img: RgbaImage): RgbaImage {
  const { width: w, height: h, data } = img;
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const xx = Math.min(w - 1, Math.max(0, x + dx));
            const yy = Math.min(h - 1, Math.max(0, y + dy));
            sum += data[(yy * w + xx) * 4 + c] ?? 0;
          }
        }
        out[(y * w + x) * 4 + c] = Math.round(sum / 9);
      }
    }
  }
  return { data: out, width: w, height: h };
}

function hamming(a: bigint, b: bigint): number {
  let x = a ^ b;
  let n = 0;
  while (x > 0n) {
    n += Number(x & 1n);
    x >>= 1n;
  }
  return n;
}

const sum = (h: Float32Array): number => h.reduce((a, b) => a + b, 0);

function expectAppError(fn: () => unknown, code: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(AppError);
  expect((caught as AppError).code).toBe(code);
}

// --- dHash (prd 3.2.1, 3.4) ---

describe('dHash', () => {
  it('sets every bit when each row gets darker to the right', () => {
    const img = image(DHASH_WIDTH, DHASH_HEIGHT, (x) => [250 - x * 20, 250 - x * 20, 250 - x * 20]);

    const hash = dHash(img);

    expect(hash).toBe((1n << 64n) - 1n);
  });

  it('sets no bit when each row gets brighter to the right or is flat', () => {
    const rising = image(DHASH_WIDTH, DHASH_HEIGHT, (x) => [x * 20, x * 20, x * 20]);

    const hashes = [dHash(rising), dHash(solidSized(128))];

    expect(hashes).toEqual([0n, 0n]);
  });

  it('maps row 0 columns 0/1 to bit 63 and row 7 columns 7/8 to bit 0', () => {
    const first = image(DHASH_WIDTH, DHASH_HEIGHT, (x, y) =>
      x === 0 && y === 0 ? [200, 200, 200] : [100, 100, 100],
    );
    const last = image(DHASH_WIDTH, DHASH_HEIGHT, (x, y) =>
      x === 7 && y === 7 ? [200, 200, 200] : [100, 100, 100],
    );

    const hashes = [dHash(first), dHash(last)];

    expect(hashes).toEqual([1n << 63n, 1n]);
  });

  it('weights channels with Rec.709 luma when comparing neighbours', () => {
    // Green (luma 182) is brighter than red (luma 54) although both channels are 255.
    const img = image(DHASH_WIDTH, DHASH_HEIGHT, (x) => (x % 2 === 0 ? [0, 255, 0] : [255, 0, 0]));

    const hash = dHash(img);

    // Row pattern 10101010 → 0xAA per row.
    expect(hash).toBe(0xaaaa_aaaa_aaaa_aaaan);
  });

  it('keeps the Hamming distance within the near-dup threshold when brightness shifts', () => {
    // prd 3.4: near-dup pair if hamming(dHash) ≤ 16
    const original = noise(DHASH_WIDTH, DHASH_HEIGHT, 7);
    const brighter = mapPixels(original, (v) => v + 30);

    const distance = hamming(dHash(original), dHash(brighter));

    expect(distance).toBeLessThanOrEqual(2);
  });

  it('gives a Hamming distance above the near-dup threshold for unrelated images', () => {
    // prd 3.4
    const a = noise(DHASH_WIDTH, DHASH_HEIGHT, 1);
    const b = noise(DHASH_WIDTH, DHASH_HEIGHT, 2);

    const distance = hamming(dHash(a), dHash(b));

    expect(distance).toBeGreaterThan(16);
  });

  it('throws E_INTERNAL when the image is not 9×8', () => {
    const img = gray(100, 8);

    expectAppError(() => dHash(img), 'E_INTERNAL');
  });
});

// --- hist64 (prd 2.2, 3.2.1) ---

describe('hist64', () => {
  it('returns 64 bins that sum to 1 when the image is noisy and colored', () => {
    const next = rng(3);
    const img = image(40, 30, () => [next() * 255, next() * 255, next() * 255]);

    const h = hist64(img);

    expect(h).toHaveLength(HIST_BINS);
    expect(sum(h)).toBeCloseTo(1, 6);
    for (const v of h) expect(v).toBeGreaterThanOrEqual(0);
  });

  it('puts a solid color into bin (r>>6)·16 + (g>>6)·4 + (b>>6)', () => {
    const h = hist64(solid([255, 64, 10]));

    expect(h[3 * 16 + 1 * 4 + 0]).toBe(1);
    expect(sum(h)).toBe(1);
  });

  it('splits a half-black half-white image between bins 0 and 63', () => {
    const img = image(10, 10, (x) => (x < 5 ? [0, 0, 0] : [255, 255, 255]));

    const h = hist64(img);

    expect([h[0], h[63]]).toEqual([0.5, 0.5]);
  });

  it('throws E_INTERNAL when the buffer length does not match the size', () => {
    const img = { data: new Uint8ClampedArray(10), width: 2, height: 2 };

    expectAppError(() => hist64(img), 'E_INTERNAL');
  });

  it('throws E_INTERNAL when the size is not a positive integer', () => {
    const img = { data: new Uint8ClampedArray(0), width: 0, height: 0 };

    expectAppError(() => hist64(img), 'E_INTERNAL');
  });
});

// --- sharpness (prd 3.2.2, 3.3: raw Laplacian variance) ---

describe('sharpness', () => {
  it('is 0 when the image is flat', () => {
    expect(sharpness(gray(128))).toBe(0);
  });

  it('ranks checkerboard > noise > blurred noise > flat', () => {
    const sharpNoise = noise(64, 64, 11);

    const values = [checkerboard(64), sharpNoise, boxBlur(sharpNoise), gray(128, 64)].map(
      sharpness,
    );

    expect(values).toEqual([...values].sort((a, b) => b - a));
    expect(new Set(values).size).toBe(4);
  });

  it('returns the raw variance of the 4-neighbour Laplacian (not normalized to 0..1)', () => {
    // Checkerboard 0/255: every interior Laplacian is ±4·255 → variance (4·255)² (mean ≈ 0).
    const value = sharpness(checkerboard(64));

    expect(value).toBeGreaterThan(1);
    expect(value).toBeCloseTo((4 * 255) ** 2, -3);
  });

  it('is 0 when the image has no interior pixel', () => {
    expect(sharpness(checkerboard(2))).toBe(0);
  });
});

// --- sharpnessTileMax (prd 3.15.1) ---

describe('sharpnessTileMax', () => {
  it('uses a 4 × 4 tile grid', () => {
    expect(SHARPNESS_TILE_GRID).toBe(4);
  });

  it('is 0 when the image is uniform', () => {
    expect(sharpnessTileMax(gray(128, 64))).toBe(0);
  });

  it('is far above the global sharpness when only one corner tile has a sharp patch', () => {
    // 64 px flat image, 14 px checker patch inside the top-left 16 px tile
    const img = image(64, 64, (x, y) =>
      x < 14 && y < 14 ? ((x + y) % 2 === 0 ? [0, 0, 0] : [255, 255, 255]) : [128, 128, 128],
    );

    const tileMax = sharpnessTileMax(img);

    expect(tileMax).toBeGreaterThan(10 * sharpness(img));
  });

  it('equals the variance of the sharpest tile when the whole image is a checkerboard', () => {
    // every interior Laplacian is ±4·255 → per-tile variance ≈ (4·255)²
    expect(sharpnessTileMax(checkerboard(64))).toBeCloseTo((4 * 255) ** 2, -3);
  });

  it('includes the remainder pixels in the last row and column of tiles', () => {
    // 15 px: tiles of 3 px, the last tile spans 9..14; detail only at x, y ≥ 13 (Laplacian ≠ 0
    // only at 12..13, which lies beyond 4·3 = 12)
    const img = image(15, 15, (x, y) =>
      x >= 13 && y >= 13 ? ((x + y) % 2 === 0 ? [0, 0, 0] : [255, 255, 255]) : [128, 128, 128],
    );

    expect(sharpnessTileMax(img)).toBeGreaterThan(0);
  });

  it('skips tiles with fewer than 2 interior pixels', () => {
    // 4 px: 1 px tiles, each of the 4 interior pixels alone in its tile → no tile counts
    const img = checkerboard(4);

    expect(sharpness(img)).toBeGreaterThan(0);
    expect(sharpnessTileMax(img)).toBe(0);
  });

  it('throws E_INTERNAL when the image is malformed', () => {
    expectAppError(
      () => sharpnessTileMax({ data: new Uint8ClampedArray(3), width: 2, height: 2 }),
      'E_INTERNAL',
    );
  });
});

// --- exposure (prd 3.5) ---

describe('exposure', () => {
  it('is 0 when the image is black or white (fully clipped)', () => {
    expect([exposure(gray(0)), exposure(gray(255))]).toEqual([0, 0]);
  });

  it('is ~1 when mean luma is 0.45 and nothing is clipped', () => {
    expect(exposure(gray(Math.round(0.45 * 255)))).toBeCloseTo(1, 2);
  });

  it('follows (1 − |meanLuma − 0.45| / 0.55) × (1 − clippedFraction)', () => {
    // Half mid-gray 64, half black (clipped): meanLuma = 32/255, clippedFraction = 0.5.
    const img = image(10, 10, (x) => (x < 5 ? [64, 64, 64] : [0, 0, 0]));
    const meanLuma = 32 / 255;

    const value = exposure(img);

    expect(value).toBeCloseTo((1 - Math.abs(meanLuma - 0.45) / 0.55) * 0.5, 5);
  });

  it('ranks mid-gray > dark gray > near-black', () => {
    const values = [gray(115), gray(40), gray(10)].map(exposure);

    expect(values).toEqual([...values].sort((a, b) => b - a));
  });

  it('counts luma ≤ CLIP_LOW_LUMA and ≥ CLIP_HIGH_LUMA as clipped', () => {
    const atLow = exposure(gray(CLIP_LOW_LUMA));
    const aboveLow = exposure(gray(CLIP_LOW_LUMA + 1));
    const atHigh = exposure(gray(CLIP_HIGH_LUMA));
    const belowHigh = exposure(gray(CLIP_HIGH_LUMA - 1));

    expect([atLow, atHigh]).toEqual([0, 0]);
    expect(aboveLow).toBeGreaterThan(0);
    expect(belowHigh).toBeGreaterThan(0);
  });

  it('marks a black frame as dark and accidental-level exposure', () => {
    // prd 3.3: dark if exposure < 0.15; accidental if exposure < 0.10 and colorfulness < 0.05
    const black = gray(0);

    expect(exposure(black)).toBeLessThan(0.1);
    expect(colorfulness(black)).toBeLessThan(0.05);
  });
});

// --- colorfulness (prd 3.5) ---

describe('colorfulness', () => {
  it('is 0 when the image is gray', () => {
    expect(colorfulness(noise(32, 32, 5))).toBe(0);
  });

  it('ranks saturated > pastel > gray', () => {
    const saturated = image(32, 32, (x) => (x < 16 ? [255, 0, 0] : [0, 0, 255]));
    const pastel = image(32, 32, (x) => (x < 16 ? [200, 170, 170] : [170, 170, 200]));

    const values = [saturated, pastel, gray(128)].map(colorfulness);

    expect(values[0]).toBeGreaterThan(values[1] ?? 1);
    expect(values[1]).toBeGreaterThan(values[2] ?? 1);
  });

  it('matches min(1, M/100) of Hasler–Süsstrunk for a solid color', () => {
    // Solid (200, 100, 50): σ = 0, rg = 100, yb = 100 → M = 0.3 · √(100² + 100²).
    const value = colorfulness(solid([200, 100, 50]));

    expect(value).toBeCloseTo((0.3 * Math.hypot(100, 100)) / 100, 5);
  });

  it('is capped at 1 when M exceeds 100', () => {
    const img = image(32, 32, (x, y) => ((x + y) % 2 === 0 ? [255, 0, 255] : [0, 255, 0]));

    expect(colorfulness(img)).toBe(1);
  });
});

// --- tone (prd 3.20.1) ---

/** Rec.709 luma (0..1) of 0..255 sRGB values, with the core weights. */
const lumaOf = ([r, g, b]: Rgb): number =>
  (LUMA_WEIGHTS[0] * r + LUMA_WEIGHTS[1] * g + LUMA_WEIGHTS[2] * b) / 255;

describe('tone', () => {
  // prd 3.20.1: same Rec.709 weights as the core slide color math
  it('uses the core LUMA_WEIGHTS for every luma metric', () => {
    expect([LUMA_R, LUMA_G, LUMA_B]).toEqual([...LUMA_WEIGHTS]);
  });

  // prd 3.20.1
  it('returns 64 bins that sum to 1 when the image is noisy and colored', () => {
    const next = rng(4);
    const img = image(37, 23, () => [next() * 255, next() * 255, next() * 255]);

    const t = tone(img);

    expect(t.lumaHist).toHaveLength(TONE_HIST_BINS);
    expect(sum(t.lumaHist)).toBeCloseTo(1, 6);
    for (const v of t.lumaHist) expect(v).toBeGreaterThanOrEqual(0);
  });

  // prd 3.20.1: bin = min(63, floor(luma · 64)), luma = Rec.709 of sRGB values
  it('bins a solid color by the Rec.709 luma of its sRGB values', () => {
    // (255, 0, 0): luma 0.2126 → bin 13; equal-channel sums would give a different bin
    const red = tone(solid([255, 0, 0])).lumaHist;
    const green = tone(solid([0, 255, 0])).lumaHist;

    expect(red[Math.floor(lumaOf([255, 0, 0]) * 64)]).toBe(1);
    expect(red[13]).toBe(1);
    expect(green[Math.floor(0.7152 * 64)]).toBe(1);
  });

  // prd 3.20.1
  it('puts black into bin 0 and white into bin 63 when the image is half black half white', () => {
    const img = image(10, 10, (x) => (x < 5 ? [0, 0, 0] : [255, 255, 255]));

    const h = tone(img).lumaHist;

    expect([h[0], h[63]]).toEqual([0.5, 0.5]);
  });

  // prd 3.20.1
  it('averages only pixels with luma in [0.1, 0.9] when computing midMean', () => {
    // black (luma 0) and white (1) are excluded; (200, 100, 50) has luma ≈ 0.47
    const img = image(3, 1, (x) =>
      x === 0 ? [0, 0, 0] : x === 1 ? [255, 255, 255] : [200, 100, 50],
    );

    const { midMean } = tone(img);

    expect(midMean[0]).toBeCloseTo(200 / 255, 6);
    expect(midMean[1]).toBeCloseTo(100 / 255, 6);
    expect(midMean[2]).toBeCloseTo(50 / 255, 6);
  });

  // prd 3.20.1: [0.1, 0.9] is inclusive
  it('includes pixels on the 0.1 and 0.9 luma edges and excludes pixels just outside', () => {
    const inLow = 26; // luma 26/255 ≈ 0.102 ≥ 0.1
    const outLow = 25; // ≈ 0.098 < 0.1
    const inHigh = 229; // ≈ 0.898 ≤ 0.9
    const outHigh = 230; // ≈ 0.902 > 0.9
    const img = image(4, 1, (x) => {
      const v = [inLow, outLow, inHigh, outHigh][x] ?? 0;
      return [v, v, v];
    });

    const { midMean } = tone(img);

    expect(midMean[0]).toBeCloseTo((inLow + inHigh) / 2 / 255, 6);
    expect(TONE_MID_LUMA_MIN).toBe(0.1);
    expect(TONE_MID_LUMA_MAX).toBe(0.9);
  });

  // prd 3.20.1: "all pixels when none"
  it('averages all pixels when no pixel has a mid-tone luma', () => {
    const img = image(4, 1, (x) => (x < 2 ? [10, 0, 0] : [255, 255, 240]));

    const { midMean } = tone(img);

    expect(midMean[0]).toBeCloseTo((10 + 10 + 255 + 255) / 4 / 255, 6);
    expect(midMean[1]).toBeCloseTo((255 + 255) / 4 / 255, 6);
    expect(midMean[2]).toBeCloseTo((240 + 240) / 4 / 255, 6);
  });

  it('throws E_INTERNAL when the image is malformed', () => {
    expectAppError(
      () => tone({ data: new Uint8ClampedArray(5), width: 2, height: 2 }),
      'E_INTERNAL',
    );
  });
});

// --- combined + ranges ---

describe('tier1Metrics', () => {
  it('returns the dHash of the 9×8 input and the hist of the tier-1 image', () => {
    const tier1 = noise(40, 30, 9);
    const small = noise(DHASH_WIDTH, DHASH_HEIGHT, 9);

    const m = tier1Metrics(tier1, small);

    expect(m.dHash).toBe(dHash(small));
    expect(Array.from(m.hist)).toEqual(Array.from(hist64(tier1)));
  });
});

describe('tier2Metrics', () => {
  it('counts edges across tile boundaries once in the full frame and in the owning tile', () => {
    const img = image(11, 9, (x, y) => (x === 4 && y === 4 ? [255, 255, 255] : [0, 0, 0]));
    const m = tier2Metrics(img);
    // The 9x7 interior has one -4 and four +1 responses in units of 255.
    // The 2x2 tile starting at (4,4) contains [-4, 1, 1, 0].
    expect(m.sharpness).toBeCloseTo((20 * 255 ** 2) / 63, 6);
    expect(m.sharpnessTileMax).toBeCloseTo(4.25 * 255 ** 2, 6);
  });

  it('equals the individual metrics', () => {
    const img = image(48, 36, (x, y) => [(x * 5) % 256, (y * 7) % 256, ((x + y) * 3) % 256]);

    const m = tier2Metrics(img);

    expect(m).toEqual({
      sharpness: sharpness(img),
      sharpnessTileMax: sharpnessTileMax(img),
      exposure: exposure(img),
      colorfulness: colorfulness(img),
      tone: tone(img),
    });
  });

  it('keeps exposure and colorfulness in 0..1 and sharpness ≥ 0 for random images', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const next = rng(seed);
      const img = image(24, 16, () => [next() * 255, next() * 255, next() * 255]);

      const m = tier2Metrics(img);

      expect(m.sharpness).toBeGreaterThanOrEqual(0);
      expect(m.sharpnessTileMax).toBeGreaterThanOrEqual(0);
      expect(m.exposure).toBeGreaterThanOrEqual(0);
      expect(m.exposure).toBeLessThanOrEqual(1);
      expect(m.colorfulness).toBeGreaterThanOrEqual(0);
      expect(m.colorfulness).toBeLessThanOrEqual(1);
    }
  });

  it('throws E_INTERNAL when the image is malformed', () => {
    const img = { data: new Uint8ClampedArray(12), width: 2, height: 2 };

    expectAppError(() => tier2Metrics(img), 'E_INTERNAL');
  });
});
