/** Pure pixel metrics on RGBA buffers (prd 3.2.1 tier-1, 3.2.2 tier-2, 3.5 formulas). */

type Rgba = { readonly data: Uint8ClampedArray; readonly width: number; readonly height: number };

const luma = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/**
 * dHash (prd 3.2.1): input is a 9×8 RGBA image; bit = left pixel brighter than its right neighbour.
 * Returns 16 hex chars (64 bits, row-major).
 */
export function dHashHex(img: Rgba): string {
  if (img.width !== 9 || img.height !== 8) throw new Error('dHash expects a 9×8 image');
  let hex = '';
  let nibble = 0;
  let bits = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const i = (y * 9 + x) * 4;
      const j = i + 4;
      const d = img.data;
      const left = luma(d[i] ?? 0, d[i + 1] ?? 0, d[i + 2] ?? 0);
      const right = luma(d[j] ?? 0, d[j + 1] ?? 0, d[j + 2] ?? 0);
      nibble = (nibble << 1) | (left > right ? 1 : 0);
      bits++;
      if (bits === 4) {
        hex += nibble.toString(16);
        nibble = 0;
        bits = 0;
      }
    }
  }
  return hex;
}

const POPCOUNT4 = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

/** Hamming distance between two 16-hex-char dHashes (0..64). */
export function hamming(a: string, b: string): number {
  let d = 0;
  for (let i = 0; i < 16; i++) {
    d += POPCOUNT4[parseInt(a[i] ?? '0', 16) ^ parseInt(b[i] ?? '0', 16)] ?? 0;
  }
  return d;
}

/** 4×4×4 RGB histogram, normalized to sum 1 (prd 3.2.1 `hist(64)`). */
export function histogram64(img: Rgba): Float32Array {
  const hist = new Float32Array(64);
  const d = img.data;
  const n = img.width * img.height;
  for (let i = 0; i < d.length; i += 4) {
    const bin = ((d[i] ?? 0) >> 6) * 16 + ((d[i + 1] ?? 0) >> 6) * 4 + ((d[i + 2] ?? 0) >> 6);
    hist[bin] = (hist[bin] ?? 0) + 1;
  }
  for (let i = 0; i < 64; i++) hist[i] = (hist[i] ?? 0) / Math.max(1, n);
  return hist;
}

export type Tier2Metrics = {
  readonly sharpness: number;
  readonly meanLuma: number;
  readonly clippedFraction: number;
  readonly exposure: number;
  readonly colorfulness: number;
};

/**
 * Tier-2 metrics at 512 px (prd 3.2.2, 3.5):
 * - sharpness = variance of the 4-neighbour Laplacian of luma (0..255 scale)
 * - exposure = (1 − |meanLuma − 0.45| / 0.55) × (1 − clippedFraction)
 * - colorfulness = min(1, M/100), Hasler–Süsstrunk M = σ_rgyb + 0.3·μ_rgyb
 */
export function tier2Metrics(img: Rgba): Tier2Metrics {
  const { data: d, width: w, height: h } = img;
  const n = w * h;
  const y = new Float32Array(n);
  let sumY = 0;
  let clipped = 0;
  let sRg = 0;
  let sYb = 0;
  let sRg2 = 0;
  let sYb2 = 0;
  for (let p = 0; p < n; p++) {
    const r = d[p * 4] ?? 0;
    const g = d[p * 4 + 1] ?? 0;
    const b = d[p * 4 + 2] ?? 0;
    const l = luma(r, g, b);
    y[p] = l;
    sumY += l;
    if (l <= 2 || l >= 253) clipped++;
    const rg = r - g;
    const yb = 0.5 * (r + g) - b;
    sRg += rg;
    sYb += yb;
    sRg2 += rg * rg;
    sYb2 += yb * yb;
  }
  let lapSum = 0;
  let lapSum2 = 0;
  let lapN = 0;
  for (let yy = 1; yy < h - 1; yy++) {
    for (let xx = 1; xx < w - 1; xx++) {
      const p = yy * w + xx;
      const lap =
        (y[p - 1] ?? 0) + (y[p + 1] ?? 0) + (y[p - w] ?? 0) + (y[p + w] ?? 0) - 4 * (y[p] ?? 0);
      lapSum += lap;
      lapSum2 += lap * lap;
      lapN++;
    }
  }
  const lapMean = lapSum / Math.max(1, lapN);
  const meanLuma = sumY / Math.max(1, n) / 255;
  const clippedFraction = clipped / Math.max(1, n);
  const mRg = sRg / n;
  const mYb = sYb / n;
  const sdRg = Math.sqrt(Math.max(0, sRg2 / n - mRg * mRg));
  const sdYb = Math.sqrt(Math.max(0, sYb2 / n - mYb * mYb));
  const m = Math.hypot(sdRg, sdYb) + 0.3 * Math.hypot(mRg, mYb);
  return {
    sharpness: lapSum2 / Math.max(1, lapN) - lapMean * lapMean,
    meanLuma,
    clippedFraction,
    exposure: Math.max(0, 1 - Math.abs(meanLuma - 0.45) / 0.55) * (1 - clippedFraction),
    colorfulness: Math.min(1, m / 100),
  };
}

/** Linear-interpolated percentile (p in 0..1) of a numeric list. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const idx = (s.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return (s[lo] ?? 0) + ((s[hi] ?? 0) - (s[lo] ?? 0)) * (idx - lo);
}

export function timingStats(ms: readonly number[]): {
  n: number;
  meanMs: number;
  medianMs: number;
  p95Ms: number;
} {
  const mean = ms.reduce((a, b) => a + b, 0) / Math.max(1, ms.length);
  return { n: ms.length, meanMs: mean, medianMs: percentile(ms, 0.5), p95Ms: percentile(ms, 0.95) };
}
