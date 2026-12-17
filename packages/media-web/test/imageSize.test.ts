import { AppError } from '@trip-pack/core';
import { describe, expect, it, vi } from 'vitest';

import { readHeifSize } from '../src/heifSize';
import {
  orientedSize,
  readPhotoHeader,
  readPhotoSize,
  sniffPhoto,
  sniffPhotoFormat,
} from '../src/imageSize';
import { box, concat, fullBox, str, u32 } from './fixtures/isobmff';
import { makeHeic, makeJpeg, makePng, makeWebp } from './fixtures/media';

async function expectDecodeFailed(promise: Promise<unknown>): Promise<void> {
  const error: unknown = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AppError);
  expect((error as AppError).code).toBe('E_DECODE_FAILED');
}

describe('sniffPhotoFormat', () => {
  it('detects containers by magic bytes', async () => {
    expect(await sniffPhotoFormat(await makeJpeg(4, 4))).toBe('jpeg');
    expect(await sniffPhotoFormat(await makePng(4, 4))).toBe('png');
    expect(await sniffPhotoFormat(await makeWebp(4, 4))).toBe('webp');
    expect(await sniffPhotoFormat(makeHeic({ width: 4, height: 4 }))).toBe('heic');
    expect(await sniffPhotoFormat(new Blob(['hello world']))).toBeNull();
  });

  it('detects HEIF by a compatible brand when the major brand is generic', async () => {
    const ftyp = box('ftyp', str('mif1'), u32(0), str('mif1'), str('heic'));

    expect(await sniffPhotoFormat(new Blob([ftyp]))).toBe('heic');
  });

  it('detects HEIF when the brand sits beyond 32 bytes of a long iPhone ftyp', async () => {
    const brands = ['MiHB', 'MiHA', 'MiHE', 'MiPr', 'tmap', 'miaf', 'heix'].map(str);
    const ftyp = box('ftyp', str('MiHB'), u32(0), ...brands);

    expect(await sniffPhotoFormat(new Blob([ftyp]))).toBe('heic');
  });

  it('returns null for an AVIF ftyp even though it lists mif1', async () => {
    // prd 3.1.2: AVIF is not an accepted format
    const ftyp = box('ftyp', str('avif'), u32(0), str('avif'), str('mif1'), str('miaf'));

    expect(await sniffPhotoFormat(new Blob([ftyp]))).toBeNull();
  });

  it('reports an AVIF ftyp as notHeif when sniffing the container', async () => {
    // T5 re-review: an AVIF named .heic must not pass as HEIC
    const ftyp = box('ftyp', str('avif'), u32(0), str('avif'), str('mif1'), str('miaf'));

    expect(await sniffPhoto(new Blob([ftyp]))).toBe('notHeif');
  });

  it('returns null for an MP4 ftyp', async () => {
    const ftyp = box('ftyp', str('isom'), u32(512), str('isom'), str('iso2'), str('mp41'));

    expect(await sniffPhotoFormat(new Blob([ftyp]))).toBeNull();
  });
});

describe('readPhotoSize', () => {
  it('shares one header read for detection and dimensions', async () => {
    const files = [
      makeHeic({ width: 32, height: 16 }),
      await makePng(32, 16),
      await makeWebp(32, 16),
      await makeJpeg(32, 16),
    ];
    for (const file of files) {
      const slice = vi.spyOn(file, 'slice');
      const header = await readPhotoHeader(file);
      if (!header.sniff || header.sniff === 'notHeif') throw new Error('unexpected format');
      expect(await header.size(header.sniff)).toMatchObject({ widthPx: 32, heightPx: 16 });
      expect(slice).toHaveBeenCalledTimes(1);
    }
  });

  it('skips large mdat before HEIF metadata', async () => {
    const file = makeHeic({ width: 32, height: 16, rotationDeg: 90 });
    const end = new DataView(await file.slice(0, 4).arrayBuffer()).getUint32(0);
    const padded = new Blob([
      file.slice(0, end),
      box('mdat', new Uint8Array(8192)),
      file.slice(end),
    ]);
    expect(await (await readPhotoHeader(padded)).size('heic')).toMatchObject({
      widthPx: 16,
      heightPx: 32,
    });
  });

  it.each([4095, 12000])(
    'reads a JPEG frame at byte %i after a large APP segment',
    async (offset) => {
      const length = offset - 4;
      const file = new Blob([
        new Uint8Array([0xff, 0xd8, 0xff, 0xe1, length >> 8, length & 255]),
        new Uint8Array(length - 2),
        (await makeJpeg(32, 16)).slice(2),
      ]);
      expect(await readPhotoSize(file, 'jpeg')).toEqual({ widthPx: 32, heightPx: 16 });
    },
  );

  it('reads JPEG size behind an EXIF segment', async () => {
    const jpeg = await makeJpeg(40, 30, { make: 'X', dateTimeOriginal: '2026:07:14 10:00:00' });

    expect(await readPhotoSize(jpeg, 'jpeg')).toEqual({ widthPx: 40, heightPx: 30 });
  });

  it('reads PNG and WebP sizes', async () => {
    expect(await readPhotoSize(await makePng(17, 9), 'png')).toEqual({ widthPx: 17, heightPx: 9 });
    expect(await readPhotoSize(await makeWebp(21, 13), 'webp')).toEqual({
      widthPx: 21,
      heightPx: 13,
    });
  });

  it('reads extended (VP8X) and lossless (VP8L) WebP headers', async () => {
    const riff = (chunk: string, body: number[]): Blob => {
      const bytes = new Uint8Array(30);
      bytes.set(new TextEncoder().encode(`RIFF\0\0\0\0WEBP${chunk}`));
      bytes.set(body, 20);
      return new Blob([bytes]);
    };
    // VP8X: flags + 3 reserved, then (w−1, h−1) as 24-bit little-endian
    const vp8x = riff('VP8X', [0, 0, 0, 0, 0x1f, 0x03, 0x00, 0xff, 0x01, 0x00]);
    // VP8L: signature 0x2f, then 14-bit w−1 and 14-bit h−1 packed little-endian
    const bits = (100 - 1) | ((50 - 1) << 14);
    const vp8l = riff('VP8L', [
      0x2f,
      bits & 0xff,
      (bits >> 8) & 0xff,
      (bits >> 16) & 0xff,
      bits >>> 24,
    ]);

    expect(await readPhotoSize(vp8x, 'webp')).toEqual({ widthPx: 800, heightPx: 512 });
    expect(await readPhotoSize(vp8l, 'webp')).toEqual({ widthPx: 100, heightPx: 50 });
  });

  it('reads the real JPEG size when a stuffed FF 00 pretends to be a segment', async () => {
    // prd 3.26.1: decoders skip FF 00, so a fake segment must not hide the real frame header
    const real = await makeJpeg(40, 30);
    const fakeSof = [0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0];
    const hidden = new Blob([
      new Uint8Array([0xff, 0xd8, 0xff, 0x00, real.size >> 8, real.size & 255]),
      real.slice(2),
      new Uint8Array(fakeSof),
    ]);

    expect(await readPhotoSize(hidden, 'jpeg')).toEqual({ widthPx: 40, heightPx: 30 });
  });

  it('tolerates padding bytes between JPEG segments', async () => {
    const jpeg = await makeJpeg(40, 30, { make: 'X' });
    const app1Len = new DataView(await jpeg.slice(4, 6).arrayBuffer()).getUint16(0);
    const afterApp1 = 4 + app1Len;
    const padded = new Blob([jpeg.slice(0, afterApp1), new Uint8Array(10), jpeg.slice(afterApp1)]);

    expect(await readPhotoSize(padded, 'jpeg')).toEqual({ widthPx: 40, heightPx: 30 });
  });

  it('raises E_DECODE_FAILED when padding exceeds 64 bytes', async () => {
    const jpeg = await makeJpeg(40, 30, { make: 'X' });
    const app1Len = new DataView(await jpeg.slice(4, 6).arrayBuffer()).getUint16(0);
    const afterApp1 = 4 + app1Len;
    const padded = new Blob([jpeg.slice(0, afterApp1), new Uint8Array(65), jpeg.slice(afterApp1)]);

    await expectDecodeFailed(readPhotoSize(padded, 'jpeg'));
  });

  it('raises E_DECODE_FAILED for a truncated JPEG', async () => {
    const jpeg = await makeJpeg(40, 30);

    await expectDecodeFailed(readPhotoSize(jpeg.slice(0, 6), 'jpeg'));
  });

  it('raises E_DECODE_FAILED for garbage with a photo extension', async () => {
    const junk = new Blob([new Uint8Array(64).fill(1)]);

    await expectDecodeFailed(readPhotoSize(junk, 'jpeg'));
    await expectDecodeFailed(readPhotoSize(junk, 'png'));
    await expectDecodeFailed(readPhotoSize(junk, 'webp'));
    await expectDecodeFailed(readPhotoSize(junk, 'heic'));
  });
});

describe('orientedSize', () => {
  it('swaps axes for EXIF orientations 5–8 only', () => {
    // prd 2.2: width/height after orientation
    const size = { widthPx: 40, heightPx: 30 };

    expect(orientedSize(size, 6)).toEqual({ widthPx: 30, heightPx: 40 });
    expect(orientedSize(size, 8)).toEqual({ widthPx: 30, heightPx: 40 });
    expect(orientedSize(size, 3)).toEqual(size);
    expect(orientedSize(size, 1)).toEqual(size);
  });
});

describe('readHeifSize', () => {
  it('returns ispe size of the primary item', async () => {
    expect(await readHeifSize(makeHeic({ width: 4032, height: 3024 }))).toEqual({
      widthPx: 4032,
      heightPx: 3024,
      rotationDeg: 0,
    });
  });

  it('swaps width and height for irot 90 and 270', async () => {
    // prd 2.2: HEIF transforms are authoritative; EXIF Orientation is not applied
    const r90 = await readHeifSize(makeHeic({ width: 400, height: 300, rotationDeg: 90 }));
    const r180 = await readHeifSize(makeHeic({ width: 400, height: 300, rotationDeg: 180 }));

    expect(r90).toEqual({ widthPx: 300, heightPx: 400, rotationDeg: 90 });
    expect(r180).toEqual({ widthPx: 400, heightPx: 300, rotationDeg: 180 });
  });

  it('raises E_FILE_TOO_LARGE when the coded size exceeds the pixel limit', async () => {
    // prd 3.26.1
    const error: unknown = await readHeifSize(makeHeic({ width: 60_000, height: 60_000 })).catch(
      (e: unknown) => e,
    );

    expect((error as AppError).code).toBe('E_FILE_TOO_LARGE');
  });

  it('finds meta after mdat', async () => {
    const heic = makeHeic({ width: 64, height: 48, mdatFirst: true });

    expect(await readHeifSize(heic)).toMatchObject({ widthPx: 64, heightPx: 48 });
  });

  it('raises E_DECODE_FAILED when a child box overruns its parent', async () => {
    const ftyp = box('ftyp', str('heic'), u32(0), str('mif1'));
    const meta = fullBox('meta', 0, 0, concat(u32(4096), str('pitm'), u32(0)));

    await expectDecodeFailed(readHeifSize(new Blob([ftyp, meta])));
  });

  it('raises E_DECODE_FAILED when a top-level box is truncated', async () => {
    const ftyp = box('ftyp', str('heic'), u32(0), str('mif1'));

    await expectDecodeFailed(readHeifSize(new Blob([ftyp, u32(1000), str('meta')])));
  });

  it('raises E_DECODE_FAILED for largesize below 16', async () => {
    const ftyp = box('ftyp', str('heic'), u32(0), str('mif1'));
    const bad = concat(u32(1), str('free'), u32(0), u32(8));

    await expectDecodeFailed(readHeifSize(new Blob([ftyp, bad, new Uint8Array(16)])));
  });

  it('raises E_DECODE_FAILED when there is no meta box or no ispe', async () => {
    const ftyp = box('ftyp', str('heic'), u32(0), str('mif1'));
    const noIspe = fullBox('meta', 0, 0, fullBox('pitm', 0, 0, new Uint8Array([0, 1])));

    await expectDecodeFailed(readHeifSize(new Blob([ftyp, box('free')])));
    await expectDecodeFailed(readHeifSize(new Blob([ftyp, noIspe])));
  });

  it('raises E_DECODE_FAILED when the first box is not ftyp', async () => {
    await expectDecodeFailed(readHeifSize(new Blob([box('free', u32(0))])));
  });
});
