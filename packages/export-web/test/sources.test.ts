import { type MediaItem, isAppError } from '@trip-pack/core';
import { exportSizeFor } from '@trip-pack/render-web';
import { describe, expect, it } from 'vitest';

import {
  createBrowserDecodeSource,
  decodeSizePx,
  exportSourcesFrom,
  resizeOption,
  type ExportSource,
} from '../src/sources';
import { cropSlide, fitSlide, makeJpeg, rejection, withExif } from './helpers';

function pixel(bitmap: ImageBitmap, x: number, y: number): [number, number, number] {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('no 2d context');
  ctx.drawImage(bitmap, 0, 0);
  const d = ctx.getImageData(x, y, 1, 1).data;
  return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0];
}

/** The minimum export size (prd 3.17.1), the fixed size of prd 3.12.1. */
const EXPORT_SIZE = { widthPx: 1080, heightPx: 1350 } as const;

describe('decodeSizePx', () => {
  // planning §3: decode at the required size (no full-resolution bitmaps)
  it('scales a crop source so the crop window reaches 1080×1350 when the source is larger', () => {
    const size = decodeSizePx(cropSlide('a'), 3000, 4000, EXPORT_SIZE);

    // crop 1 × 0.9375 → required 1080 × 1440 → rW 0.36, rH 0.36 → 1080 × 1440
    expect(size).toEqual({ widthPx: 1080, heightPx: 1440 });
  });

  it('scales a fit source into the 1080×1350 box when the source is larger', () => {
    const size = decodeSizePx(fitSlide('a'), 4000, 3000, EXPORT_SIZE);

    expect(size).toEqual({ widthPx: 1080, heightPx: 810 });
  });

  // planning §3: a source of exactly the required size is decoded as is (scale 1)
  it('keeps the source size when it is exactly the required size', () => {
    expect(decodeSizePx(cropSlide('a'), 1080, 1440, EXPORT_SIZE)).toEqual({
      widthPx: 1080,
      heightPx: 1440,
    });
  });

  // 2141 · min(1080/1606, 1350/2141) = 1350.0000000000002 in floating point: must stay 1350
  it('does not round up floating-point noise when the scaled side is a whole number', () => {
    expect(decodeSizePx(fitSlide('a'), 1606, 2141, EXPORT_SIZE)).toEqual({
      widthPx: 1013,
      heightPx: 1350,
    });
  });

  // prd 3.17.1: decode size follows the per-slide output size (4032-wide crop 0.6 → 2160×2700)
  it('decodes a crop at the size of its full-quality output when the source is large', () => {
    const slide = { ...cropSlide('a'), crop: { x: 0.2, y: 0, w: 0.6, h: 1 } };
    const size = exportSizeFor(slide, { widthPx: 4032, heightPx: 3024 }, '4:5');

    // required 2160 / 0.6 = 3600 × 2700 → rW 0.893, rH 0.893 of 4032×3024
    expect(decodeSizePx(slide, 4032, 3024, size)).toEqual({ widthPx: 3600, heightPx: 2700 });
  });

  // prd 3.12.1: never upscale (render-web requiredSourceSizePx contract)
  it('never upscales when the source is smaller than required', () => {
    expect(decodeSizePx(cropSlide('a'), 600, 800, EXPORT_SIZE)).toEqual({
      widthPx: 600,
      heightPx: 800,
    });
  });
});

// planning §3: decode at the required size; one axis only so the aspect ratio is kept
describe('resizeOption', () => {
  it('pins a tie of both scales to the width', () => {
    expect(
      resizeOption({ widthPx: 3000, heightPx: 4000 }, { widthPx: 1080, heightPx: 1440 }),
    ).toEqual({ resizeWidth: 1080 });
  });

  it('gives only the height when the height scale binds', () => {
    expect(resizeOption({ widthPx: 40, heightPx: 80 }, { widthPx: 20, heightPx: 41 })).toEqual({
      resizeHeight: 41,
    });
  });

  // Height 41 alone would give 20.5 × 41 and undershoot the required width 40.
  it('gives no resize when one axis needs the full source size', () => {
    expect(resizeOption({ widthPx: 40, heightPx: 80 }, { widthPx: 40, heightPx: 41 })).toEqual({});
  });

  it('gives no resize when the target is not smaller than the source', () => {
    expect(resizeOption({ widthPx: 600, heightPx: 800 }, { widthPx: 600, heightPx: 800 })).toEqual(
      {},
    );
  });
});

describe('exportSourcesFrom', () => {
  it('maps items with a file to sources when the ingest result is given', () => {
    const file = new File(['x'], 'a.jpg');
    const item = { id: 'a', kind: 'photo', width: 30, height: 40 } as unknown as MediaItem;
    const missing = { id: 'b', kind: 'video', width: 1, height: 1 } as unknown as MediaItem;

    const sources = exportSourcesFrom([item, missing], new Map([['a', file]]));

    expect([...sources.entries()]).toEqual([
      ['a', { file, kind: 'photo', widthPx: 30, heightPx: 40 }],
    ]);
  });
});

describe('createBrowserDecodeSource', () => {
  // skill reels-media-pipeline §0: orientation applied exactly once
  it('applies the EXIF orientation once and downscales to the oriented target size', async () => {
    // Stored 80×40 (left red, right blue); Orientation 6 = rotate 90° CW → oriented 40×80,
    // red on top.
    const jpeg = withExif(await makeJpeg(80, 40), 'TestCam', 6);
    const source: ExportSource = {
      file: new File([jpeg], 'r.jpg', { type: 'image/jpeg' }),
      kind: 'photo',
      widthPx: 40,
      heightPx: 80,
    };
    const decode = createBrowserDecodeSource(new Map([['r', source]]));

    const bitmap = await decode('r', { widthPx: 20, heightPx: 40 }, new AbortController().signal);

    try {
      expect([bitmap.width, bitmap.height]).toEqual([20, 40]);
      const [r, , b] = pixel(bitmap, 10, 5);
      expect(r).toBeGreaterThan(200);
      expect(b).toBeLessThan(60);
    } finally {
      bitmap.close();
    }
  });

  // planning §3: one axis only, so a target whose rounding disagrees with the aspect never distorts
  it('keeps the oriented aspect when the target rounding disagrees with it', async () => {
    const jpeg = withExif(await makeJpeg(80, 40), 'TestCam', 6); // oriented 40×80
    const source: ExportSource = {
      file: new File([jpeg], 'r.jpg', { type: 'image/jpeg' }),
      kind: 'photo',
      widthPx: 40,
      heightPx: 80,
    };
    const decode = createBrowserDecodeSource(new Map([['r', source]]));

    const bitmap = await decode('r', { widthPx: 20, heightPx: 41 }, new AbortController().signal);

    try {
      expect(bitmap.height).toBe(41);
      expect(Math.abs(bitmap.width - 20.5)).toBeLessThanOrEqual(0.5);
    } finally {
      bitmap.close();
    }
  });

  // prd §4 E_DECODE_FAILED (mapped to E_EXPORT_FAILED by the export)
  it('rejects with E_DECODE_FAILED when the browser cannot decode the file', async () => {
    const source: ExportSource = {
      file: new File(['not an image'], 'x.heic', { type: 'image/heic' }),
      kind: 'photo',
      widthPx: 10,
      heightPx: 10,
    };
    const decode = createBrowserDecodeSource(new Map([['x', source]]));

    const error = await rejection(
      decode('x', { widthPx: 10, heightPx: 10 }, new AbortController().signal),
    );

    expect(isAppError(error) && error.code).toBe('E_DECODE_FAILED');
  });

  // prd §4 E_INTERNAL: inconsistent input
  it('rejects with E_INTERNAL when the item has no source', async () => {
    const decode = createBrowserDecodeSource(new Map());

    const error = await rejection(
      decode('nope', { widthPx: 1, heightPx: 1 }, new AbortController().signal),
    );

    expect(isAppError(error) && error.code).toBe('E_INTERNAL');
  });

  // prd 3.12.3
  it('rejects with E_CANCELLED when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const decode = createBrowserDecodeSource(new Map());

    const error = await rejection(decode('a', { widthPx: 1, heightPx: 1 }, controller.signal));

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
  });
});
