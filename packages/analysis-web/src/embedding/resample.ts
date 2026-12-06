/**
 * PIL-compatible bicubic resize (Pillow `Image.resize(..., BICUBIC)`, a = −0.5, antialiased support,
 * horizontal pass then vertical pass with an 8-bit intermediate). HF image processors use PIL, so the
 * browser must resample the same way or embeddings drift (reels-media-pipeline §0; T3: canvas
 * smoothing gave cos 0.90–0.99 to the reference, this port 1.0000 on fp16 graphs).
 * Ported from `spikes/ml/src/resample.ts`.
 */
import type { RgbaPixels } from './preprocess';

function bicubic(x: number): number {
  const a = -0.5;
  const t = Math.abs(x);
  if (t < 1) return ((a + 2) * t - (a + 3)) * t * t + 1;
  if (t < 2) return (((t - 5) * t + 8) * t - 4) * a;
  return 0;
}

type Coeffs = {
  readonly start: Int32Array;
  readonly count: Int32Array;
  readonly weights: Float64Array;
  readonly stride: number;
};

/** Port of Pillow's `precompute_coeffs` (Resample.c). */
function coeffs(inSize: number, outSize: number): Coeffs {
  const scale = inSize / outSize;
  const filterScale = Math.max(scale, 1);
  const support = 2 * filterScale;
  const stride = Math.ceil(support) * 2 + 1;
  const start = new Int32Array(outSize);
  const count = new Int32Array(outSize);
  const weights = new Float64Array(outSize * stride);
  for (let xx = 0; xx < outSize; xx++) {
    const center = (xx + 0.5) * scale;
    const xmin = Math.max(Math.trunc(center - support + 0.5), 0);
    const xmax = Math.min(Math.trunc(center + support + 0.5), inSize) - xmin;
    let sum = 0;
    for (let x = 0; x < xmax; x++) {
      const w = bicubic((x + xmin - center + 0.5) / filterScale);
      weights[xx * stride + x] = w;
      sum += w;
    }
    for (let x = 0; x < xmax; x++) {
      weights[xx * stride + x] = (weights[xx * stride + x] ?? 0) / (sum || 1);
    }
    start[xx] = xmin;
    count[xx] = xmax;
  }
  return { start, count, weights, stride };
}

const clip8 = (v: number): number => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));

function horizontal(src: RgbaPixels, outW: number): Uint8ClampedArray {
  const { width: inW, height: inH } = src;
  const cx = coeffs(inW, outW);
  const tmp = new Uint8ClampedArray(outW * inH * 4);
  for (let y = 0; y < inH; y++) {
    for (let xx = 0; xx < outW; xx++) {
      const s = cx.start[xx] ?? 0;
      const n = cx.count[xx] ?? 0;
      for (let c = 0; c < 4; c++) {
        let acc = 0;
        for (let k = 0; k < n; k++) {
          acc += (src.data[(y * inW + s + k) * 4 + c] ?? 0) * (cx.weights[xx * cx.stride + k] ?? 0);
        }
        tmp[(y * outW + xx) * 4 + c] = clip8(acc);
      }
    }
  }
  return tmp;
}

function vertical(
  tmp: Uint8ClampedArray,
  inH: number,
  outW: number,
  outH: number,
): Uint8ClampedArray {
  const cy = coeffs(inH, outH);
  const out = new Uint8ClampedArray(outW * outH * 4);
  for (let yy = 0; yy < outH; yy++) {
    const s = cy.start[yy] ?? 0;
    const n = cy.count[yy] ?? 0;
    for (let x = 0; x < outW; x++) {
      for (let c = 0; c < 4; c++) {
        let acc = 0;
        for (let k = 0; k < n; k++) {
          acc += (tmp[((s + k) * outW + x) * 4 + c] ?? 0) * (cy.weights[yy * cy.stride + k] ?? 0);
        }
        out[(yy * outW + x) * 4 + c] = clip8(acc);
      }
    }
  }
  return out;
}

/** Resizes RGBA pixels to `outW`×`outH` exactly like Pillow's BICUBIC filter. */
export function resizeBicubic(src: RgbaPixels, outW: number, outH: number): RgbaPixels {
  const tmp = horizontal(src, outW);
  return { data: vertical(tmp, src.height, outW, outH), width: outW, height: outH };
}
