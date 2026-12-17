/**
 * The real `metrics.worker.ts` in a module worker (T12 review): a transferred `ImageBitmap` in,
 * dHash / hist / tier-2 metrics out, the bitmap detached from the main thread.
 */
import { HIST_BINS, TONE_HIST_BINS } from '@trip-pack/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createPixelReader } from '../src/pixelReader';

import {
  createMetricsPool,
  measureTier1,
  measureTier2,
  type MetricsPool,
} from '../src/metricsClient';

const ALL_BITS = (1n << 64n) - 1n;

let pool: MetricsPool | null = null;

afterEach(() => {
  pool?.dispose();
  pool = null;
});

/** Horizontal gradient from white (left) to black (right): every pixel is brighter than its right neighbour. */
function gradientBitmap(widthPx = 90, heightPx = 80): ImageBitmap {
  const canvas = new OffscreenCanvas(widthPx, heightPx);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  const gradient = ctx.createLinearGradient(0, 0, widthPx, 0);
  gradient.addColorStop(0, '#fff');
  gradient.addColorStop(1, '#000');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, widthPx, heightPx);
  return canvas.transferToImageBitmap();
}

function solidBitmap(color: string, widthPx = 64, heightPx = 48): ImageBitmap {
  const canvas = new OffscreenCanvas(widthPx, heightPx);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, widthPx, heightPx);
  return canvas.transferToImageBitmap();
}

describe('metrics worker (browser)', () => {
  it('clears earlier pixels between transparent frames and handles size changes', () => {
    const read = createPixelReader();
    for (const bitmap of [
      solidBitmap('red'),
      solidBitmap('transparent'),
      gradientBitmap(),
      solidBitmap('#11223380'),
    ]) {
      try {
        const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d', {
          willReadFrequently: true,
        })!;
        ctx.drawImage(bitmap, 0, 0);
        expect(read(bitmap).data).toEqual(ctx.getImageData(0, 0, bitmap.width, bitmap.height).data);
      } finally {
        bitmap.close();
      }
    }
  });
  it('returns an all-ones dHash and transfers the bitmap when the image darkens to the right', async () => {
    pool = createMetricsPool({ size: 1 });
    const bitmap = gradientBitmap();

    const result = await measureTier1(pool, bitmap);

    expect(result.dHash).toBe(ALL_BITS);
    expect(result.hist).toHaveLength(HIST_BINS);
    expect(result.hist.reduce((s, v) => s + v, 0)).toBeCloseTo(1, 5);
    expect(bitmap.width).toBe(0); // detached: ownership moved to the worker, which closes it
  });

  it('puts the whole histogram into one bin when the image is a single color', async () => {
    pool = createMetricsPool({ size: 1 });

    const { hist } = await measureTier1(pool, solidBitmap('#f00'));

    expect(Math.max(...hist)).toBeCloseTo(1, 5);
    expect(hist.filter((v) => v > 0)).toHaveLength(1);
  });

  it('measures zero sharpness and low colorfulness when the tier-2 image is flat gray', async () => {
    pool = createMetricsPool({ size: 1 });

    const result = await measureTier2(pool, solidBitmap('#777', 512, 384));

    expect(result.sharpness).toBe(0);
    expect(result.sharpnessTileMax).toBe(0); // prd 3.15.1
    expect(result.colorfulness).toBeCloseTo(0, 5);
    expect(result.exposure).toBeGreaterThan(0.5);
  });

  it('returns tone with a Float32Array luma histogram from the worker when the image is flat gray', async () => {
    // prd 3.20.1: #777 = 119/255 ≈ 0.467 → bin 29, midMean = 119/255 per channel
    pool = createMetricsPool({ size: 1 });

    const { tone } = await measureTier2(pool, solidBitmap('#777', 512, 384));

    expect(tone.lumaHist).toBeInstanceOf(Float32Array);
    expect(tone.lumaHist).toHaveLength(TONE_HIST_BINS);
    expect(tone.lumaHist[Math.floor((119 / 255) * TONE_HIST_BINS)]).toBeCloseTo(1, 5);
    for (const c of tone.midMean) expect(c).toBeCloseTo(119 / 255, 5);
  });
});
