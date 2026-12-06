/**
 * `createExportDecoder` (T19/T20c) in a real browser: a canvas JPEG decoded at the requested size
 * through the browser path, and the decoder cleanup. No committed binaries, no user media.
 */
import type { MediaItem } from '@trip-pack/core';
import { type ExportSources, exportSourcesFrom } from '@trip-pack/export-web';
import { describe, expect, it } from 'vitest';

import { createExportDecoder } from '../src/pipeline/exportWiring';

async function jpegFile(widthPx: number, heightPx: number): Promise<File> {
  const canvas = new OffscreenCanvas(widthPx, heightPx);
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('no 2d context');
  ctx.fillStyle = '#c03020';
  ctx.fillRect(0, 0, widthPx, heightPx);
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
  return new File([blob], 'photo.jpg', { type: 'image/jpeg' });
}

function photo(id: string, widthPx: number, heightPx: number): MediaItem {
  return {
    id,
    kind: 'photo',
    format: 'jpeg',
    fileName: 'photo.jpg',
    relativePath: 'photo.jpg',
    sizeBytes: 1,
    width: widthPx,
    height: heightPx,
    capturedAt: 0,
    capturedAtSource: 'exif',
    tzOffsetMin: 0,
    gps: null,
    device: null,
    features: null,
  };
}

async function setup(): Promise<{ items: MediaItem[]; sources: ExportSources }> {
  const items = [photo('p1', 1600, 1200)];
  const sources = exportSourcesFrom(items, new Map([['p1', await jpegFile(1600, 1200)]]));
  return { items, sources };
}

describe('createExportDecoder', () => {
  it('decodes a JPEG through the browser path at the requested size when it is not HEIC', async () => {
    const { items, sources } = await setup();
    const decoder = createExportDecoder(sources, items, false);

    const bitmap = await decoder.decodeSource(
      'p1',
      { widthPx: 800, heightPx: 600 },
      new AbortController().signal,
    );

    try {
      expect([bitmap.width, bitmap.height]).toEqual([800, 600]);
    } finally {
      bitmap.close();
      decoder.dispose();
    }
  });

  it('rejects with E_DECODE_FAILED and the item id when the file is not an image', async () => {
    const items = [photo('bad', 1600, 1200)];
    const broken = new File([new Uint8Array([0xff, 0xd8, 0x00, 0x01])], 'bad.jpg', {
      type: 'image/jpeg',
    });
    const decoder = createExportDecoder(
      exportSourcesFrom(items, new Map([['bad', broken]])),
      items,
      false,
    );

    const result = decoder.decodeSource(
      'bad',
      { widthPx: 800, heightPx: 600 },
      new AbortController().signal,
    );

    await expect(result).rejects.toMatchObject({
      code: 'E_DECODE_FAILED',
      details: { itemId: 'bad' },
    });
    decoder.dispose();
  });

  it('can be disposed twice when no HEIC decoder was created', async () => {
    const { items, sources } = await setup();
    const decoder = createExportDecoder(sources, items, false);

    decoder.dispose();

    expect(() => {
      decoder.dispose();
    }).not.toThrow();
  });
});
