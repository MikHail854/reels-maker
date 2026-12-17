import { AppError, MAX_PHOTO_PIXELS } from '@trip-pack/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createHeicDecoder, type HeicDecoder } from '../src/heic';
import { LARGE_PHOTO_PIXELS, RASTER_DECODE_TIMEOUT_MS } from '../src/decodeConstants';
import { decodeExifThumbnail, decodeTier1, decodeTier2 } from '../src/imageDecode';
import { buildHeif, HEVC_STREAMS } from './fixtures/heif';
import { makePng } from './fixtures/media';
import { quadrants } from './fixtures/pixels';
import { makeQuadJpeg, QUADRANTS_BY_ORIENTATION, quadJpegBytes } from './fixtures/quad';

function codeOf(e: unknown): string | null {
  return e instanceof AppError ? e.code : null;
}

/** Records every ImageBitmap created via createImageBitmap / transferToImageBitmap. */
function trackBitmaps(): ImageBitmap[] {
  const created: ImageBitmap[] = [];
  const realCreate = globalThis.createImageBitmap.bind(globalThis) as (
    ...args: unknown[]
  ) => Promise<ImageBitmap>;
  vi.spyOn(globalThis, 'createImageBitmap').mockImplementation(async (...args: unknown[]) => {
    const b = await realCreate(...args);
    created.push(b);
    return b;
  });
  // eslint-disable-next-line @typescript-eslint/unbound-method -- re-bound with .call(this)
  const realTransfer = OffscreenCanvas.prototype.transferToImageBitmap;
  vi.spyOn(OffscreenCanvas.prototype, 'transferToImageBitmap').mockImplementation(function (
    this: OffscreenCanvas,
  ) {
    const b = realTransfer.call(this);
    created.push(b);
    return b;
  });
  return created;
}

/** Bitmaps still open (a closed ImageBitmap reports 0×0). */
function openBitmaps(list: ReadonlyArray<ImageBitmap>): ImageBitmap[] {
  return list.filter((b) => b.width !== 0 || b.height !== 0);
}

let heic: HeicDecoder | null = null;
afterEach(() => {
  vi.restoreAllMocks();
  heic?.dispose();
  heic = null;
});

describe('decodeTier2', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    'applies EXIF orientation %i exactly once at 512 px',
    async (o) => {
      // prd 3.2.2 (512 px) + prd 2.2 (orientation applied once)
      const jpeg = await makeQuadJpeg(1024, 512, { orientation: o });

      const bitmap = await decodeTier2({ file: jpeg, format: 'jpeg' });

      expect([bitmap.width, bitmap.height]).toEqual(o >= 5 ? [256, 512] : [512, 256]);
      expect(quadrants(bitmap)).toEqual(QUADRANTS_BY_ORIENTATION[o]);
      bitmap.close();
    },
  );

  it('never upscales when the photo is smaller than 512 px', async () => {
    const bitmap = await decodeTier2({ file: await makePng(200, 100), format: 'png' });

    expect([bitmap.width, bitmap.height]).toEqual([200, 100]);
    bitmap.close();
  });

  it('uses the given upright size instead of reading the header', async () => {
    const jpeg = await makeQuadJpeg(1024, 512, { orientation: 6 });

    const bitmap = await decodeTier2({
      file: jpeg,
      format: 'jpeg',
      widthPx: 512,
      heightPx: 1024,
      orientation: 6,
    });

    expect([bitmap.width, bitmap.height]).toEqual([256, 512]);
    bitmap.close();
  });

  it('reads no EXIF when the upright size is given', async () => {
    // T8 review: orientation is read lazily, only when needed
    const jpeg = await makeQuadJpeg(1024, 512, { orientation: 6 });
    const slice = vi.spyOn(Blob.prototype, 'slice');

    const bitmap = await decodeTier2({ file: jpeg, format: 'jpeg', widthPx: 512, heightPx: 1024 });

    expect(slice).not.toHaveBeenCalled();
    expect([bitmap.width, bitmap.height]).toEqual([256, 512]);
    bitmap.close();
  });

  it('raises E_DECODE_FAILED when the file is broken', async () => {
    // prd 3.2.4: decode failure → decode_failed (E_DECODE_FAILED), run continues
    const good = await makeQuadJpeg(64, 64);
    const broken = new Blob([good.slice(0, 200)], { type: 'image/jpeg' });

    const error = await decodeTier2({
      file: broken,
      format: 'jpeg',
      widthPx: 64,
      heightPx: 64,
      orientation: 1,
    }).catch((e: unknown) => e);

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
  });

  it('raises E_CANCELLED when aborted', async () => {
    const jpeg = await makeQuadJpeg(64, 64);

    const error = await decodeTier2(
      { file: jpeg, format: 'jpeg' },
      { signal: AbortSignal.abort() },
    ).catch((e: unknown) => e);

    expect(codeOf(error)).toBe('E_CANCELLED');
  });

  it('never hands a photo over the pixel limit to the browser decoder', async () => {
    // prd 3.26.1
    const create = vi.spyOn(globalThis, 'createImageBitmap');
    const src = { file: await makePng(4, 4), format: 'png' as const, heightPx: 1 };

    const error = await decodeTier2({ ...src, widthPx: MAX_PHOTO_PIXELS + 1 }).catch(
      (e: unknown) => e,
    );

    expect(codeOf(error)).toBe('E_FILE_TOO_LARGE');
    expect(create).not.toHaveBeenCalled();
  });

  it('decodes very large photos one at a time', async () => {
    // prd 3.26.1: memory of one large frame at a time
    const real = globalThis.createImageBitmap.bind(globalThis);
    const finish: Array<() => void> = [];
    const create = vi.spyOn(globalThis, 'createImageBitmap').mockImplementation(
      () =>
        new Promise<ImageBitmap>((resolve) => {
          finish.push(() => resolve(real(new ImageData(1, 1))));
        }),
    );
    const file = await makePng(4, 4);
    const src = { file, format: 'png' as const, widthPx: LARGE_PHOTO_PIXELS + 1, heightPx: 1 };

    const both = [decodeTier2(src), decodeTier2(src)];
    await vi.waitFor(() => expect(finish).toHaveLength(1));
    expect(create).toHaveBeenCalledTimes(1);
    finish[0]?.();
    await vi.waitFor(() => expect(finish).toHaveLength(2));
    finish[1]?.();

    for (const bitmap of await Promise.all(both)) bitmap.close();
  });

  it('gives up with E_DECODE_FAILED when the browser decoder never answers', async () => {
    // prd 3.26.3
    const file = await makePng(4, 4);
    vi.useFakeTimers();
    try {
      vi.spyOn(globalThis, 'createImageBitmap').mockReturnValue(new Promise(() => undefined));
      const result = decodeTier2({ file, format: 'png', widthPx: 4, heightPx: 4 }).catch(
        (e: unknown) => e,
      );
      await vi.advanceTimersByTimeAsync(RASTER_DECODE_TIMEOUT_MS);

      expect(codeOf(await result)).toBe('E_DECODE_FAILED');
    } finally {
      vi.useRealTimers();
    }
  });

  it('decodes a HEIC through the HEIC decoder', async () => {
    heic = createHeicDecoder({ heicNative: false, webCodecs: false });
    const file = buildHeif({
      primary: { kind: 'item', stream: HEVC_STREAMS.quad64 },
      transforms: [{ type: 'irot', ccwDeg: 180 }],
    });

    const bitmap = await decodeTier2({ file, format: 'heic' }, { heic });

    expect(quadrants(bitmap)).toEqual(['W', 'B', 'G', 'R']);
    bitmap.close();
  });

  it('raises E_INTERNAL when a HEIC is decoded without a HEIC decoder', async () => {
    const file = buildHeif({ primary: { kind: 'item', stream: HEVC_STREAMS.quad64 } });

    expect(codeOf(await decodeTier2({ file, format: 'heic' }).catch((e: unknown) => e))).toBe(
      'E_INTERNAL',
    );
  });
});

describe('decodeTier1', () => {
  it('uses the EXIF thumbnail rotated by Orientation 6 when it is 160 px', async () => {
    // prd 3.2.1: embedded thumbnail ≥ 160 px; T2: thumbnails are stored un-rotated
    const thumbnail = await quadJpegBytes(160, 120);
    const jpeg = await makeQuadJpeg(1600, 1200, { orientation: 6, thumbnail });
    const created = trackBitmaps();

    const r = await decodeTier1({ file: jpeg, format: 'jpeg' });

    expect(r.source).toBe('exifThumb');
    expect([r.bitmap.width, r.bitmap.height]).toEqual([120, 160]);
    expect(quadrants(r.bitmap)).toEqual(QUADRANTS_BY_ORIENTATION[6]);
    expect(openBitmaps(created)).toEqual([r.bitmap]); // no leaked intermediates
    r.bitmap.close();
  });

  it('falls back to one 512 decode when the EXIF thumbnail is below 160 px', async () => {
    const thumbnail = await quadJpegBytes(128, 96);
    const jpeg = await makeQuadJpeg(1600, 1200, { orientation: 1, thumbnail });

    const r = await decodeTier1({ file: jpeg, format: 'jpeg' });

    expect(r.source).toBe('from512');
    expect([r.bitmap.width, r.bitmap.height]).toEqual([256, 192]);
    expect(r.tier2).toBeNull();
    r.bitmap.close();
  });

  it('rejects a letterboxed EXIF thumbnail when its aspect differs from the photo', async () => {
    const thumbnail = await quadJpegBytes(160, 120);
    const jpeg = await makeQuadJpeg(1600, 900, { thumbnail });

    const r = await decodeTier1({ file: jpeg, format: 'jpeg' });

    expect(r.source).toBe('from512');
    r.bitmap.close();
  });

  it('returns the 512 image too when keepTier2 is set and no thumbnail exists', async () => {
    const created = trackBitmaps();

    const r = await decodeTier1(
      { file: await makePng(1024, 768), format: 'png' },
      { keepTier2: true },
    );

    expect(r.source).toBe('from512');
    expect([r.bitmap.width, r.bitmap.height]).toEqual([256, 192]);
    expect(r.tier2 && [r.tier2.width, r.tier2.height]).toEqual([512, 384]);
    expect(openBitmaps(created)).toHaveLength(2);
    r.bitmap.close();
    r.tier2?.close();
  });

  it('closes the 512 image when keepTier2 is not set', async () => {
    const created = trackBitmaps();

    const r = await decodeTier1({ file: await makePng(1024, 768), format: 'png' });

    expect(openBitmaps(created)).toEqual([r.bitmap]);
    r.bitmap.close();
  });

  it('honours a custom tier-1 size when T3 changes it', async () => {
    const r = await decodeTier1(
      { file: await makePng(1000, 500), format: 'png' },
      { tier1LongSidePx: 224 },
    );

    expect([r.bitmap.width, r.bitmap.height]).toEqual([224, 112]);
    r.bitmap.close();
  });

  it('uses the HEIF thumbnail item when it is at least 160 px', async () => {
    // prd 3.2.1 + planning §3: HEIC tier 1 = thmb item via libheif
    heic = createHeicDecoder({ heicNative: false, webCodecs: false });
    const s = HEVC_STREAMS;
    const file = buildHeif({
      primary: {
        kind: 'grid',
        rows: 3,
        columns: 4,
        widthPx: 256,
        heightPx: 192,
        tiles: Array(12).fill(s.red64),
      },
      thumbnail: s.quad192x144,
    });

    const r = await decodeTier1({ file, format: 'heic' }, { heic });

    expect(r.source).toBe('heifThumb');
    expect(quadrants(r.bitmap)).toEqual(['R', 'G', 'B', 'W']);
    r.bitmap.close();
  });

  it('derives tier 1 from the primary image when the HEIC has no thumbnail', async () => {
    heic = createHeicDecoder({ heicNative: false, webCodecs: false });
    const file = buildHeif({ primary: { kind: 'item', stream: HEVC_STREAMS.quad64 } });

    const r = await decodeTier1({ file, format: 'heic' }, { heic });

    expect(r.source).toBe('from512');
    expect([r.bitmap.width, r.bitmap.height]).toEqual([64, 64]);
    r.bitmap.close();
  });

  it('raises E_DECODE_FAILED when the photo is broken', async () => {
    const error = await decodeTier1({ file: new Blob([new Uint8Array(64)]), format: 'png' }).catch(
      (e: unknown) => e,
    );

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
  });
});

describe('decodeExifThumbnail', () => {
  it('ignores a thumbnail that declares a huge size without decoding it', async () => {
    // prd 3.26.1
    const thumbnail = await quadJpegBytes(160, 120);
    const sof = thumbnail.findIndex((v, i) => v === 0xff && thumbnail[i + 1] === 0xc0);
    thumbnail.set([0xff, 0xff, 0xff, 0xff], sof + 5); // height, width
    const jpeg = await makeQuadJpeg(320, 240, { orientation: 1, thumbnail });
    const create = vi.spyOn(globalThis, 'createImageBitmap');

    expect(await decodeExifThumbnail(jpeg, 1, { widthPx: 320, heightPx: 240 }, 256)).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it('returns null when the JPEG has no thumbnail', async () => {
    const jpeg = await makeQuadJpeg(320, 240, { orientation: 1 });

    expect(await decodeExifThumbnail(jpeg, 1, { widthPx: 320, heightPx: 240 }, 256)).toBeNull();
  });
});
