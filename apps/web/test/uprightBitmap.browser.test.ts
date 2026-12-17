/**
 * Portrait JPEGs with an EXIF rotation on a `bitmaprenderer` canvas (prd 3.11.5 "EXIF orientation
 * applied"): checked on a screenshot, because the defect shows only in the composited pixels.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';

import type { PhotoItem } from '@trip-pack/core';

import { createMediaService } from '../src/review/mediaService';

let host: HTMLElement | null = null;
afterEach(() => {
  host?.remove();
  host = null;
});

/** EXIF APP1 with Orientation 6 (rotate 90° clockwise to show), TIFF little-endian. */
const APP1_ROTATE_90 = new Uint8Array([
  0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12,
  0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0,
]);

/** Stored 400×300, left half red, right half blue: upright it is 300×400, red above blue. */
async function rotatedJpeg(): Promise<File> {
  const canvas = new OffscreenCanvas(400, 300);
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('no 2d context');
  ctx.fillStyle = '#ff0000';
  ctx.fillRect(0, 0, 200, 300);
  ctx.fillStyle = '#0000ff';
  ctx.fillRect(200, 0, 200, 300);
  const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
  return new File([jpeg.slice(0, 2), APP1_ROTATE_90, jpeg.slice(2)], 'a.jpg', {
    type: 'image/jpeg',
  });
}

const ITEM: PhotoItem = {
  id: 'a',
  kind: 'photo',
  format: 'jpeg',
  fileName: 'a.jpg',
  relativePath: 'a.jpg',
  sizeBytes: 1000,
  width: 300,
  height: 400,
  capturedAt: 0,
  capturedAtSource: 'exif',
  tzOffsetMin: 0,
  gps: null,
  device: null,
  features: null,
};

/** Colours on screen at the top-right and bottom-left of `bitmap` shown on a canvas. */
async function shownCorners(bitmap: ImageBitmap): Promise<string[]> {
  const canvas = document.createElement('canvas');
  canvas.style.width = '150px';
  canvas.style.height = '200px';
  canvas.dataset['testid'] = 'shown';
  document.body.append(canvas);
  host = canvas;
  canvas.getContext('bitmaprenderer')?.transferFromImageBitmap(bitmap);
  const base64 = await page.getByTestId('shown').screenshot({ save: false });
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const shot = await createImageBitmap(new Blob([bytes]));
  const ctx = new OffscreenCanvas(shot.width, shot.height).getContext('2d');
  if (ctx === null) throw new Error('no 2d context');
  ctx.drawImage(shot, 0, 0);
  const at = (x: number, y: number): string => {
    const [r = 0, , b = 0] = ctx.getImageData(x * shot.width, y * shot.height, 1, 1).data;
    return r > b ? 'red' : 'blue';
  };
  return [at(0.8, 0.2), at(0.2, 0.8)];
}

describe('photos with an EXIF rotation', () => {
  it.each(['image', 'thumbnail'] as const)('are shown upright by %s', async (kind) => {
    const file = await rotatedJpeg();
    const service = createMediaService([ITEM], new Map([['a', file]]));
    const { signal } = new AbortController();

    const bitmap = await (kind === 'image'
      ? service.image('a', { widthPx: 150, heightPx: 200 }, signal)
      : service.thumbnail('a', signal));

    expect(bitmap.width).toBeLessThan(bitmap.height);
    expect(await shownCorners(bitmap)).toEqual(['red', 'blue']);
    service.dispose();
  });
});
