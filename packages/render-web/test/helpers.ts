import {
  AppError,
  IDENTITY_COLOR,
  type LutId,
  type Rect,
  type Slide,
  type SlideColor,
  type SlideMode,
} from '@trip-pack/core';
import pixelmatch from 'pixelmatch';
import { expect, inject } from 'vitest';
import { commands } from 'vitest/browser';

/** RGB in 0..255. */
export type Rgb = readonly [number, number, number];

export const NEUTRAL: SlideColor = IDENTITY_COLOR;
export const FULL: Rect = { x: 0, y: 0, w: 1, h: 1 };

/** Smallest and largest export sizes (prd 3.17.1: 1080×1350 … 2160×2700). */
export const EXPORT_MIN_SIZE = { widthPx: 1080, heightPx: 1350 } as const;
export const EXPORT_MAX_SIZE = { widthPx: 2160, heightPx: 2700 } as const;

/** Builds a Slide for tests. */
export function makeSlide(mode: SlideMode, crop: Rect = FULL, color: SlideColor = NEUTRAL): Slide {
  return { itemId: 'item-1', mode, crop, color };
}

/** Bitmap from a per-pixel function (exact values: no colour conversion, no premultiplication). */
export function makeBitmap(
  widthPx: number,
  heightPx: number,
  pixel: (x: number, y: number) => Rgb,
): Promise<ImageBitmap> {
  const data = new ImageData(widthPx, heightPx);
  for (let y = 0; y < heightPx; y++) {
    for (let x = 0; x < widthPx; x++) {
      const [r, g, b] = pixel(x, y);
      const i = (y * widthPx + x) * 4;
      data.data[i] = r;
      data.data[i + 1] = g;
      data.data[i + 2] = b;
      data.data[i + 3] = 255;
    }
  }
  return createImageBitmap(data, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
}

/** Canvas whose WebGL2 context is passed once to `patch` when the renderer creates it. */
export function canvasWith(patch: (context: WebGL2RenderingContext) => void): OffscreenCanvas {
  const canvas = new OffscreenCanvas(1, 1);
  const getContext = canvas.getContext.bind(canvas) as (type: string, options?: unknown) => unknown;
  let patched = false;
  const patchedGetContext = (type: string, options?: unknown): unknown => {
    const context = getContext(type, options);
    if (!patched && context instanceof WebGL2RenderingContext) {
      patched = true;
      patch(context);
    }
    return context;
  };
  canvas.getContext = patchedGetContext as typeof canvas.getContext;
  return canvas;
}

/** Single-colour bitmap. */
export function flatBitmap(widthPx: number, heightPx: number, rgb: Rgb): Promise<ImageBitmap> {
  return makeBitmap(widthPx, heightPx, () => rgb);
}

/** Quadrants: top-left red, top-right green, bottom-left blue, bottom-right white. */
export function quadrantBitmap(widthPx: number, heightPx: number): Promise<ImageBitmap> {
  return makeBitmap(widthPx, heightPx, (x, y) => {
    const right = x >= widthPx / 2;
    const bottom = y >= heightPx / 2;
    if (!bottom) return right ? [0, 255, 0] : [255, 0, 0];
    return right ? [255, 255, 255] : [0, 0, 255];
  });
}

/**
 * Synthetic "test card" (no user media): a colour gradient, a grey ramp, saturated bars, a skin-ish
 * patch and a white disc, so crop position, orientation, blur and LUT changes are all visible.
 */
export function testCardBitmap(widthPx: number, heightPx: number): Promise<ImageBitmap> {
  const bars: Rgb[] = [
    [230, 40, 40],
    [240, 200, 40],
    [40, 180, 60],
    [40, 170, 220],
    [60, 60, 210],
    [200, 60, 200],
  ];
  return makeBitmap(widthPx, heightPx, (x, y) => {
    const u = x / (widthPx - 1);
    const v = y / (heightPx - 1);
    const dx = u - 0.5;
    const dy = (v - 0.45) * (heightPx / widthPx);
    if (dx * dx + dy * dy < 0.01) return [250, 250, 245];
    if (v > 0.8) {
      const g = Math.round(u * 255);
      return [g, g, g];
    }
    if (v > 0.6) return bars[Math.min(bars.length - 1, Math.floor(u * bars.length))] ?? [0, 0, 0];
    if (u < 0.15 && v < 0.2) return [224, 172, 140];
    return [Math.round(u * 255), Math.round(v * 200 + 30), Math.round((1 - u) * 180 + 40)];
  });
}

/** Reads the pixels of a bitmap (does not close it). */
export function readPixels(bitmap: ImageBitmap): ImageData {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true });
  if (ctx === null) throw new Error('2d context unavailable');
  ctx.drawImage(bitmap, 0, 0);
  return ctx.getImageData(0, 0, bitmap.width, bitmap.height, { colorSpace: 'srgb' });
}

/** Reads the pixels of an image blob (PNG/JPEG). */
export async function readBlobPixels(blob: Blob): Promise<ImageData> {
  const bitmap = await createImageBitmap(blob, {
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  });
  try {
    return readPixels(bitmap);
  } finally {
    bitmap.close();
  }
}

/** RGB of one pixel. */
export function pixelAt(image: ImageData, x: number, y: number): Rgb {
  const i = (Math.floor(y) * image.width + Math.floor(x)) * 4;
  return [image.data[i] ?? -1, image.data[i + 1] ?? -1, image.data[i + 2] ?? -1];
}

/** Asserts every channel is within `tolerance` of `expected`. */
export function expectRgbClose(actual: Rgb, expected: Rgb, tolerance: number): void {
  actual.forEach((v, i) => {
    expect(
      Math.abs(v - (expected[i] ?? 0)),
      `channel ${i}: ${actual.join(',')} vs ${expected.join(',')}`,
    ).toBeLessThanOrEqual(tolerance);
  });
}

/** Awaits `promise` and returns its AppError rejection; fails when it resolves or rejects otherwise. */
export async function rejection(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error('expected a rejection');
}

/** JPEG markers used by the tests. */
export const JPEG_MARKER = Object.freeze({ APP1: 0xe1, DQT: 0xdb, SOS: 0xda });

/**
 * Payloads (bytes after the 2-byte length) of every header segment of a JPEG with `marker`, in file
 * order. Walks the segment chain from SOI up to and including SOS (no headers follow the scan).
 */
export async function jpegSegments(blob: Blob, marker: number): Promise<Uint8Array[]> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  expect([bytes[0], bytes[1]], 'SOI').toEqual([0xff, 0xd8]);
  const found: Uint8Array[] = [];
  for (let i = 2; i + 3 < bytes.length && bytes[i] === 0xff;) {
    const current = bytes[i + 1] ?? 0;
    const length = ((bytes[i + 2] ?? 0) << 8) | (bytes[i + 3] ?? 0);
    if (current === marker) found.push(bytes.slice(i + 4, i + 2 + length));
    if (current === JPEG_MARKER.SOS) break;
    i += 2 + length;
  }
  return found;
}

/** Text of a shipped look LUT (`packages/assets/luts/<id>.cube`). */
export function readLutText(id: LutId): Promise<string> {
  return commands.readFile(`../assets/luts/${id}.cube`); // relative to the project root;
}

/** A loader reading the shipped LUT files, counting calls per id. */
export function countingLutLoader(): {
  readonly load: (id: LutId) => Promise<string>;
  readonly calls: LutId[];
} {
  const calls: LutId[] = [];
  return {
    calls,
    load: (id) => {
      calls.push(id);
      return readLutText(id);
    },
  };
}

/** `.cube` text of an identity LUT of edge `n`. */
export function identityCube(n: number): string {
  const rows: string[] = ['TITLE "identity"', `LUT_3D_SIZE ${n}`];
  for (let b = 0; b < n; b++) {
    for (let g = 0; g < n; g++) {
      for (let r = 0; r < n; r++) {
        rows.push([r, g, b].map((v) => (v / (n - 1)).toFixed(6)).join(' '));
      }
    }
  }
  return rows.join('\n');
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function encodePng(image: ImageData): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(image.width, image.height);
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('2d context unavailable');
  ctx.putImageData(image, 0, 0);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return new Uint8Array(await blob.arrayBuffer());
}

/** pixelmatch colour threshold (0..1, YIQ/OKLab distance) — small: GPU rounding only. */
export const GOLDEN_THRESHOLD = 0.05;
/** Max share of mismatching pixels. */
export const GOLDEN_MAX_DIFF_RATIO = 0.002;
/** Where a failed golden comparison writes its pixelmatch diff PNG (git-ignored). */
export const GOLDEN_DIFF_DIR = 'test/golden/__diff__';

/**
 * Compares `image` with `test/golden/<name>.png` (pixelmatch, {@link GOLDEN_THRESHOLD}); on a
 * mismatch the diff image is written to {@link GOLDEN_DIFF_DIR}. With `pnpm test:update-golden` it
 * (re)writes the golden instead.
 */
export async function expectMatchesGolden(name: string, image: ImageData): Promise<void> {
  const path = `test/golden/${name}.png`; // commands resolve paths from the project root
  if (inject('updateGolden')) {
    await commands.writeFile(path, toBase64(await encodePng(image)), { encoding: 'base64' });
    return;
  }
  let encoded: string;
  try {
    encoded = await commands.readFile(path, { encoding: 'base64' });
  } catch {
    throw new Error(
      `Golden ${path} is missing; run "pnpm --filter @trip-pack/render-web test:update-golden"`,
    );
  }
  const golden = await readBlobPixels(new Blob([fromBase64(encoded)], { type: 'image/png' }));
  expect([image.width, image.height]).toEqual([golden.width, golden.height]);
  const diffImage = new ImageData(image.width, image.height);
  const diff = pixelmatch(image.data, golden.data, diffImage.data, image.width, image.height, {
    threshold: GOLDEN_THRESHOLD,
  });
  const maxDiff = Math.floor(image.width * image.height * GOLDEN_MAX_DIFF_RATIO);
  let diffNote = '';
  if (diff > maxDiff) {
    const diffPath = `${GOLDEN_DIFF_DIR}/${name}.png`;
    await commands.writeFile(diffPath, toBase64(await encodePng(diffImage)), {
      encoding: 'base64',
    });
    diffNote = `; diff image: ${diffPath}`;
  }
  expect(diff, `${name}: ${diff} pixels differ${diffNote}`).toBeLessThanOrEqual(maxDiff);
}
