/**
 * Metrics worker (prd 3.2.1, 3.2.2, 3.13): receives already decoded, upright images — a transferred
 * `ImageBitmap` or RGBA pixels — and returns the classic metrics of `metrics.ts`. It never decodes
 * files: HEIC and video posters are decoded by the single orchestrator-side `HeicDecoder` (T8).
 *
 * Ownership: every method takes ownership of its input and closes an `ImageBitmap` in `finally`.
 * Errors are rethrown as serialized AppErrors so the pool can rebuild them.
 */
import * as Comlink from 'comlink';

import {
  DHASH_HEIGHT,
  DHASH_WIDTH,
  type RgbaImage,
  type Tier1Metrics,
  type Tier2Metrics,
  tier1Metrics,
  tier2Metrics,
} from './metrics';
import { rethrowForTransfer } from './pool';

/** A decoded, upright image handed to the worker. */
export type MetricsInput = ImageBitmap | RgbaImage;

function context(widthPx: number, heightPx: number): OffscreenCanvasRenderingContext2D {
  const canvas = new OffscreenCanvas(widthPx, heightPx);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2d context unavailable');
  // Same resampling as the T3 spike, on which the dHash threshold was calibrated (prd 3.4).
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}

/** Drawable form of the input (RGBA pixels are put onto a canvas). */
function drawable(input: MetricsInput): ImageBitmap | OffscreenCanvas {
  if (input instanceof ImageBitmap) return input;
  const ctx = context(input.width, input.height);
  ctx.putImageData(
    // No copy: the buffer was transferred to this worker (metricsClient guarantees an ArrayBuffer).
    new ImageData(input.data as Uint8ClampedArray<ArrayBuffer>, input.width, input.height),
    0,
    0,
  );
  return ctx.canvas;
}

/** Draws `src` scaled to `widthPx`×`heightPx` (aspect ignored) and reads the pixels back. */
function readPixels(
  src: ImageBitmap | OffscreenCanvas,
  widthPx: number,
  heightPx: number,
): RgbaImage {
  const ctx = context(widthPx, heightPx);
  ctx.drawImage(src, 0, 0, widthPx, heightPx);
  const { data, width, height } = ctx.getImageData(0, 0, widthPx, heightPx);
  return { data, width, height };
}

/** Full-size pixels: RGBA input is used as is, a bitmap is read back once. */
function fullPixels(input: MetricsInput): RgbaImage {
  return input instanceof ImageBitmap ? readPixels(input, input.width, input.height) : input;
}

function release(input: MetricsInput): void {
  if (input instanceof ImageBitmap) input.close();
}

const api = {
  /** Tier-1 metrics of the tier-1 image (≤ 256 px long side): dHash + hist (prd 3.2.1). */
  tier1(input: MetricsInput): Tier1Metrics {
    try {
      // The canvas is used only for the 9×8 dHash rendition; hist reads the input directly.
      const small = readPixels(drawable(input), DHASH_WIDTH, DHASH_HEIGHT);
      const result = tier1Metrics(fullPixels(input), small);
      return Comlink.transfer(result, [result.hist.buffer]);
    } catch (error) {
      return rethrowForTransfer(error);
    } finally {
      release(input);
    }
  },

  /**
   * Tier-2 metrics of the 512 px image: sharpness, sharpnessTileMax, exposure, colorfulness, tone
   * (prd 3.2.2, 3.15.1, 3.20.1).
   */
  tier2(input: MetricsInput): Tier2Metrics {
    try {
      const result = tier2Metrics(fullPixels(input));
      return Comlink.transfer(result, [result.tone.lumaHist.buffer]);
    } catch (error) {
      return rethrowForTransfer(error);
    } finally {
      release(input);
    }
  },
};

/** RPC surface of the metrics worker. */
export type MetricsWorkerApi = typeof api;

Comlink.expose(api);
