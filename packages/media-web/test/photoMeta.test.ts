import { parseExifDateTime } from '@trip-pack/core';
import { fileParsers } from 'exifr';
import { describe, expect, it } from 'vitest';

import { ensureExifrPatched, isExifrPatched } from '../src/exifr';
import { deviceName, gpsFromExif, photoMetaFromTags, readPhotoMeta } from '../src/photoMeta';
import { makeHeic, makeJpeg, makePng, makeWebp } from './fixtures/media';

describe('ensureExifrPatched', () => {
  it('registers the long-ftyp HEIC parser idempotently', () => {
    expect(ensureExifrPatched()).toBe(true);
    expect(ensureExifrPatched()).toBe(true);

    expect(isExifrPatched()).toBe(true);
  });

  it('accepts a 52-byte iPhone ftyp that the original exifr parser rejects', async () => {
    ensureExifrPatched();
    const head = new Uint8Array(await makeHeic({ width: 8, height: 8 }).slice(0, 64).arrayBuffer());
    const dv = new DataView(head.buffer);
    const view = {
      byteLength: head.length,
      getUint16: (o: number) => dv.getUint16(o),
      getString: (o: number, n: number) => String.fromCharCode(...head.slice(o, o + n)),
    };
    type Parser = { canHandle(v: typeof view, firstTwoBytes: number): boolean };
    const patched = fileParsers.get('heic') as Parser;
    const original = Object.getPrototypeOf(patched) as Parser;

    expect(dv.getUint32(0)).toBe(52);
    expect(original.canHandle(view, 0)).toBe(false);
    expect(patched.canHandle(view, 0)).toBe(true);
  });

  it('rejects files without the heic brand', async () => {
    ensureExifrPatched();
    const head = new Uint8Array(
      await makeHeic({ width: 8, height: 8, compatibleBrands: ['mif1', 'avif'] })
        .slice(0, 64)
        .arrayBuffer(),
    );
    const dv = new DataView(head.buffer);
    head.set([0x61, 0x76, 0x69, 0x66], 8); // major brand 'avif'
    const view = {
      byteLength: head.length,
      getUint16: (o: number) => dv.getUint16(o),
      getString: (o: number, n: number) => String.fromCharCode(...head.slice(o, o + n)),
    };
    const patched = fileParsers.get('heic') as { canHandle(v: typeof view, f: number): boolean };

    expect(patched.canHandle(view, 0)).toBe(false);
    expect(patched.canHandle(view, 0xffd8)).toBe(false);
  });
});

describe('readPhotoMeta', () => {
  it('reads time, offset, GPS, device and orientation from JPEG EXIF', async () => {
    // prd 3.1.5
    const jpeg = await makeJpeg(40, 30, {
      make: 'TestCam',
      model: 'TestCam X1',
      orientation: 6,
      dateTimeOriginal: '2026:07:14 18:30:05',
      subSecTimeOriginal: '25',
      offsetTimeOriginal: '+02:00',
      gps: { lat: 48.5, lon: 2.25 },
    });

    const meta = await readPhotoMeta(jpeg);

    expect(meta.wallMs).toBe(Date.UTC(2026, 6, 14, 18, 30, 5, 250));
    expect(meta.tzOffsetMin).toBe(120);
    expect(meta.gps?.lat).toBeCloseTo(48.5, 6);
    expect(meta.gps?.lon).toBeCloseTo(2.25, 6);
    expect(meta.device).toBe('TestCam X1');
    expect(meta.orientation).toBe(6);
  });

  it('signs GPS by the S/W refs', async () => {
    const jpeg = await makeJpeg(8, 8, { gps: { lat: -33.75, lon: -70.5 } });

    const meta = await readPhotoMeta(jpeg);

    expect(meta.gps?.lat).toBeCloseTo(-33.75, 6);
    expect(meta.gps?.lon).toBeCloseTo(-70.5, 6);
  });

  it('keeps leading zeros of SubSecTimeOriginal', async () => {
    const jpeg = await makeJpeg(8, 8, {
      dateTimeOriginal: '2026:07:14 18:30:05',
      subSecTimeOriginal: '025',
    });

    const meta = await readPhotoMeta(jpeg);

    expect(meta.wallMs).toBe(Date.UTC(2026, 6, 14, 18, 30, 5, 25));
  });

  it('ignores a numeric SubSecTimeOriginal (leading zeros lost)', () => {
    const meta = photoMetaFromTags({
      DateTimeOriginal: '2026:07:14 18:30:05',
      SubSecTimeOriginal: 25,
    });

    expect(meta.wallMs).toBe(Date.UTC(2026, 6, 14, 18, 30, 5));
  });

  it('leaves the offset null when OffsetTimeOriginal is absent', async () => {
    // prd 3.1.6: interpreted as local wall time
    const jpeg = await makeJpeg(8, 8, { dateTimeOriginal: '2026:07:14 18:30:00' });

    const meta = await readPhotoMeta(jpeg);

    expect(meta.wallMs).toBe(parseExifDateTime('2026:07:14 18:30:00'));
    expect(meta.tzOffsetMin).toBeNull();
    expect(meta.gps).toBeNull();
    expect(meta.device).toBeNull();
  });

  it('reads EXIF from a HEIC with a 52-byte ftyp when the exifr patch is active', async () => {
    // planning §3: exifr 7.1.3 rejected ftyp > 50 bytes (93% of a real iPhone set)
    const heic = makeHeic({
      width: 64,
      height: 48,
      exif: {
        make: 'Apple',
        model: 'iPhone Test',
        dateTimeOriginal: '2026:07:14 09:15:00',
        offsetTimeOriginal: '+09:00',
        gps: { lat: 35.5, lon: 139.75 },
      },
    });

    const meta = await readPhotoMeta(heic);

    expect(meta.wallMs).toBe(Date.UTC(2026, 6, 14, 9, 15));
    expect(meta.tzOffsetMin).toBe(540);
    expect(meta.gps?.lat).toBeCloseTo(35.5, 6);
    expect(meta.device).toBe('Apple iPhone Test');
  });

  it('returns empty metadata for a file without EXIF', async () => {
    const meta = await readPhotoMeta(await makePng(8, 8));

    expect(meta).toEqual({
      wallMs: null,
      tzOffsetMin: null,
      gps: null,
      device: null,
      orientation: 1,
    });
  });

  it('returns empty metadata instead of throwing for WebP (unsupported by exifr)', async () => {
    const meta = await readPhotoMeta(await makeWebp(8, 8));

    expect(meta.wallMs).toBeNull();
  });

  it('returns empty metadata for garbage bytes', async () => {
    const meta = await readPhotoMeta(new Blob([new Uint8Array(64).fill(7)]));

    expect(meta.wallMs).toBeNull();
  });
});

describe('photoMetaFromTags', () => {
  it.each([0, 9])('falls back to orientation 1 when Orientation is %s', (orientation) => {
    // prd 3.1.5: EXIF Orientation is 1..8
    expect(photoMetaFromTags({ Orientation: orientation }).orientation).toBe(1);
  });
});

describe('gpsFromExif', () => {
  it('accepts coordinates when they are exactly ±90 / ±180', () => {
    // prd 3.1.5: valid GPS range is inclusive
    expect(gpsFromExif({ GPSLatitude: 90, GPSLongitude: 180 })).toEqual({ lat: 90, lon: 180 });
    expect(
      gpsFromExif({
        GPSLatitude: 90,
        GPSLongitude: 180,
        GPSLatitudeRef: 'S',
        GPSLongitudeRef: 'W',
      }),
    ).toEqual({ lat: -90, lon: -180 });
  });

  it('rejects the point when the latitude is just above 90', () => {
    expect(gpsFromExif({ GPSLatitude: 90.0001, GPSLongitude: 10 })).toBeNull();
  });

  it('rejects the point when the longitude is just above 180', () => {
    expect(gpsFromExif({ GPSLatitude: 10, GPSLongitude: 180.0001 })).toBeNull();
  });

  it('accepts decimal degrees and rejects null island and out-of-range values', () => {
    // prd 3.1.5
    expect(
      gpsFromExif({
        GPSLatitude: 10.5,
        GPSLongitude: 20,
        GPSLatitudeRef: 'N',
        GPSLongitudeRef: 'E',
      }),
    ).toEqual({ lat: 10.5, lon: 20 });
    expect(gpsFromExif({ GPSLatitude: [0, 0, 0], GPSLongitude: [0, 0, 0] })).toBeNull();
    expect(gpsFromExif({ GPSLatitude: [95, 0, 0], GPSLongitude: [1, 0, 0] })).toBeNull();
    expect(gpsFromExif({ GPSLatitude: 'x', GPSLongitude: [1, 0, 0] })).toBeNull();
  });
});

describe('deviceName', () => {
  it('joins make and model without repeating the make', () => {
    expect(deviceName('Canon', 'Canon EOS R5')).toBe('Canon EOS R5');
    expect(deviceName('Apple', 'iPhone 15')).toBe('Apple iPhone 15');
    expect(deviceName('Apple', undefined)).toBe('Apple');
  });

  it('returns null without a make', () => {
    // prd 3.3.1 relies on device = null for "no camera Make"
    expect(deviceName(undefined, 'Model')).toBeNull();
    expect(deviceName('  ', 'Model')).toBeNull();
  });
});
