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
function coeffs(inSize: number, outSize: number, offset: number, length: number): Coeffs {
  const scale = inSize / outSize;
  const filterScale = Math.max(scale, 1);
  const support = 2 * filterScale;
  const stride = Math.ceil(support) * 2 + 1;
  const start = new Int32Array(length);
  const count = new Int32Array(length);
  const weights = new Float64Array(length * stride);
  for (let xx = 0; xx < length; xx++) {
    const center = (offset + xx + 0.5) * scale;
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

// Uint8ClampedArray handles saturation. Round first to preserve half-up ties.
const clip8 = Math.round;

/** Compute only the requested center crop, keeping the full resize's pixel coordinates. */
export function resizeBicubic(
  src: RgbaPixels,
  outW: number,
  outH: number,
  cropWidth = outW,
  cropHeight = outH,
): RgbaPixels {
  const left = Math.floor((outW - cropWidth) / 2);
  const top = Math.floor((outH - cropHeight) / 2);
  const rowBytes = cropWidth * 4;
  if (outW === src.width && outH === src.height) {
    const data = new Uint8ClampedArray(rowBytes * cropHeight);
    for (let y = 0; y < cropHeight; y++) {
      const start = ((top + y) * src.width + left) * 4;
      data.set(src.data.subarray(start, start + rowBytes), y * rowBytes);
    }
    return { data, width: cropWidth, height: cropHeight };
  }
  const cx = coeffs(src.width, outW, left, cropWidth);
  const cy = coeffs(src.height, outH, top, cropHeight);
  const first = cy.start[0]!;
  const last = cy.start[cropHeight - 1]! + cy.count[cropHeight - 1]!;
  const tmp = new Uint8ClampedArray(rowBytes * (last - first));
  for (let y = first; y < last; y++) {
    resampleLine(src.data, y * src.width * 4, 4, cx, tmp, (y - first) * rowBytes, 4);
  }
  const data = new Uint8ClampedArray(rowBytes * cropHeight);
  for (let x = 0; x < cropWidth; x++) {
    resampleLine(tmp, x * 4 - first * rowBytes, rowBytes, cy, data, x * 4, rowBytes);
  }
  return { data, width: cropWidth, height: cropHeight };
}

/** Apply identical taps to all channels, rounding to 8 bits between the two passes. */
function resampleLine(
  input: Uint8ClampedArray,
  srcOffset: number,
  srcStep: number,
  taps: Coeffs,
  output: Uint8ClampedArray,
  dstOffset: number,
  dstStep: number,
): void {
  const { start, count, weights, stride } = taps;
  for (let i = 0; i < start.length; i++) {
    let p = srcOffset + start[i]! * srcStep;
    const n = count[i]!;
    // Accumulate in the original order before rounding.
    let r = 0,
      g = 0,
      b = 0,
      a = 0;
    for (let k = 0; k < n; k++, p += srcStep) {
      const weight = weights[i * stride + k]!;
      r += input[p]! * weight;
      g += input[p + 1]! * weight;
      b += input[p + 2]! * weight;
      a += input[p + 3]! * weight;
    }
    const dst = dstOffset + i * dstStep;
    output[dst] = clip8(r);
    output[dst + 1] = clip8(g);
    output[dst + 2] = clip8(b);
    output[dst + 3] = clip8(a);
  }
}
