/**
 * `createExportDecoder` (T19/T20c) in a real browser: a canvas JPEG decoded at the requested size
 * through the browser path, and the decoder cleanup. No committed binaries, no user media.
 */
import type { MediaItem } from '@trip-pack/core';
import { type ExportSources, exportSourcesFrom } from '@trip-pack/export-web';
import type { HeicDecoder } from '@trip-pack/media-web';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createExportDecoder } from '../src/pipeline/exportWiring';
import { createMediaService } from '../src/review/mediaService';

/** Headless Chromium has no HEVC: the HEIC decoder is a stub that records its calls. */
const heicDecode = vi.hoisted(() => vi.fn<HeicDecoder['decode']>());
vi.mock('@trip-pack/media-web', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createHeicDecoder: (): HeicDecoder => ({
    decode: heicDecode,
    decodeThumbnail: () => Promise.resolve(null),
    dispose: () => undefined,
  }),
}));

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

function heicTrip(): { items: MediaItem[]; files: Map<string, File> } {
  const items = [{ ...photo('h1', 1600, 1200), format: 'heic' } as MediaItem];
  return { items, files: new Map([['h1', new File([], 'photo.heic', { type: 'image/heic' })]]) };
}

describe('HEIC downscale quality', () => {
  // Fine detail is averaged, not skipped, in the saved carousels and on review (prd 3.12.1).
  const target = { widthPx: 800, heightPx: 600 };

  beforeEach(() => {
    heicDecode.mockReset();
    heicDecode.mockImplementation(async () => ({
      bitmap: await createImageBitmap(new ImageData(8, 6)),
      path: 'webcodecs',
    }));
  });

  it('is high when a slide is saved', async () => {
    const { items, files } = heicTrip();
    const decoder = createExportDecoder(exportSourcesFrom(items, files), items, false);

    (await decoder.decodeSource('h1', target, new AbortController().signal)).close();

    expect(heicDecode.mock.calls[0]?.[1]).toBe(800);
    expect(heicDecode.mock.calls[0]?.[2]).toMatchObject({ quality: 'high' });
    decoder.dispose();
  });

  it('is high when the review screen shows the photo', async () => {
    const { items, files } = heicTrip();
    const service = createMediaService(items, files);

    (await service.image('h1', target, new AbortController().signal)).close();

    expect(heicDecode.mock.calls[0]?.[2]).toMatchObject({ quality: 'high' });
    service.dispose();
  });
});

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
