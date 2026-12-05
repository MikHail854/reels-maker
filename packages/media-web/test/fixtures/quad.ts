/**
 * "Quad" test images: top-left red, top-right green, bottom-left blue, bottom-right white —
 * every orientation (rotation/mirror) gives a distinct quadrant layout.
 */
import { buildExifApp1, type ExifSpec } from './exif';
import type { ColorClass } from './pixels';

/** Canvas with the quad pattern of `width × height` stored pixels. */
export function quadCanvas(width: number, height: number): OffscreenCanvas {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  const w = width / 2;
  const h = height / 2;
  for (const [x, y, c] of [
    [0, 0, '#f00'],
    [w, 0, '#0f0'],
    [0, h, '#00f'],
    [w, h, '#fff'],
  ] as const) {
    ctx.fillStyle = c;
    ctx.fillRect(x, y, w, h);
  }
  return canvas;
}

/** Quad JPEG with optional EXIF (APP1 right after SOI). */
export async function makeQuadJpeg(width: number, height: number, exif?: ExifSpec): Promise<Blob> {
  const jpeg = await quadCanvas(width, height).convertToBlob({ type: 'image/jpeg', quality: 0.95 });
  if (!exif) return jpeg;
  return new Blob([jpeg.slice(0, 2), buildExifApp1(exif), jpeg.slice(2)], { type: 'image/jpeg' });
}

/** Quad JPEG bytes (for an EXIF thumbnail). */
export async function quadJpegBytes(width: number, height: number): Promise<Uint8Array> {
  const blob = await makeQuadJpeg(width, height);
  return new Uint8Array(await blob.arrayBuffer());
}

/** Expected upright quadrants [TL, TR, BL, BR] of a quad image with EXIF Orientation 1–8. */
export const QUADRANTS_BY_ORIENTATION: Readonly<Record<number, ReadonlyArray<ColorClass>>> = {
  1: ['R', 'G', 'B', 'W'],
  2: ['G', 'R', 'W', 'B'],
  3: ['W', 'B', 'G', 'R'],
  4: ['B', 'W', 'R', 'G'],
  5: ['R', 'B', 'G', 'W'],
  6: ['B', 'R', 'W', 'G'],
  7: ['W', 'G', 'B', 'R'],
  8: ['G', 'W', 'R', 'B'],
};
