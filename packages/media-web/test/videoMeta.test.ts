import { AppError } from '@trip-pack/core';
import { Input } from 'mediabunny';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { VIDEO_META_TIMEOUT_MS } from '../src/decodeConstants';
import { parseIso6709, readVideoMeta } from '../src/videoMeta';
import { BASE_MS, makeVideo } from './fixtures/media';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('readVideoMeta', () => {
  it('gives up with E_DECODE_FAILED and frees the input when a container never answers', async () => {
    // prd 3.26.3
    vi.useFakeTimers();
    try {
      vi.spyOn(Input.prototype, 'getPrimaryVideoTrack').mockReturnValue(
        new Promise(() => undefined),
      );
      const dispose = vi.spyOn(Input.prototype, 'dispose');
      const result = readVideoMeta(new Blob(['x'])).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(VIDEO_META_TIMEOUT_MS);

      expect(await result).toMatchObject({ code: 'E_DECODE_FAILED' });
      expect(dispose).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads creation time, Apple keys and rotation when the MOV is iPhone-like', async () => {
    // prd 3.1.5: creation time, location atom, rotation, duration, codec
    const mov = await makeVideo({
      container: 'mov',
      width: 64,
      height: 32,
      rotation: 90,
      metadataFormat: 'mdta',
      metadata: {
        creationTime: new Date(BASE_MS),
        raw: {
          'com.apple.quicktime.location.ISO6709': '+35.6586+139.7454+040.000/',
          'com.apple.quicktime.make': 'Apple',
          'com.apple.quicktime.model': 'iPhone Test',
          'com.apple.quicktime.creationdate': '2026-07-14T21:00:00+0900',
        },
      },
    });

    const meta = await readVideoMeta(mov);

    expect(meta.createdAt).toBe(BASE_MS);
    expect(meta.tzOffsetMin).toBe(540);
    expect(meta.gps?.lat).toBeCloseTo(35.6586, 6);
    expect(meta.gps?.lon).toBeCloseTo(139.7454, 6);
    expect(meta.device).toBe('Apple iPhone Test');
    expect(meta.rotationDeg).toBe(90);
    expect({ w: meta.widthPx, h: meta.heightPx }).toEqual({ w: 32, h: 64 });
    expect(meta.durationSec).toBeCloseTo(0.5, 1);
    expect(meta.codec).toBe('avc');
  });

  it('reads the mvhd time and ©xyz location when the MP4 is Android-like', async () => {
    // prd 3.1.5: mvhd creation time, location atom
    const mp4 = await makeVideo({
      container: 'mp4',
      width: 48,
      height: 32,
      metadataFormat: 'udta',
      metadata: { creationTime: new Date(BASE_MS), raw: { '©xyz': '-33.8688+151.2093/' } },
    });

    const meta = await readVideoMeta(mp4);

    expect(meta.createdAt).toBe(BASE_MS);
    expect(meta.tzOffsetMin).toBeNull();
    expect(meta.gps?.lat).toBeCloseTo(-33.8688, 6);
    expect(meta.gps?.lon).toBeCloseTo(151.2093, 6);
    expect(meta.device).toBeNull();
    expect({ w: meta.widthPx, h: meta.heightPx }).toEqual({ w: 48, h: 32 });
  });

  it('prefers the Apple creationdate when mvhd holds a different time', async () => {
    // prd 3.1.5: Apple creationdate preferred when plausible
    const mov = await makeVideo({
      container: 'mov',
      width: 32,
      height: 32,
      metadataFormat: 'mdta',
      metadata: {
        creationTime: new Date(BASE_MS + 86_400_000), // e.g. rewritten by an export a day later
        raw: { 'com.apple.quicktime.creationdate': '2026-07-14T21:00:00+0900' },
      },
    });

    const meta = await readVideoMeta(mov);

    expect(meta.createdAt).toBe(BASE_MS);
    expect(meta.tzOffsetMin).toBe(540);
  });

  it('uses mvhd when the Apple creationdate is implausible', async () => {
    // prd 3.1.5
    const mov = await makeVideo({
      container: 'mov',
      width: 32,
      height: 32,
      metadataFormat: 'mdta',
      metadata: {
        creationTime: new Date(BASE_MS),
        raw: { 'com.apple.quicktime.creationdate': '1904-01-01T00:00:00+0000' },
      },
    });

    const meta = await readVideoMeta(mov);

    expect(meta.createdAt).toBe(BASE_MS);
    expect(meta.tzOffsetMin).toBeNull();
  });

  it('falls back to the Apple creationdate when the container time is missing', async () => {
    // prd 3.1.5
    const mov = await makeVideo({
      container: 'mov',
      width: 32,
      height: 32,
      metadataFormat: 'mdta',
      metadata: {
        creationTime: null, // mvhd creation_time = 0
        raw: { 'com.apple.quicktime.creationdate': '2026-07-14T21:00:00+0900' },
      },
    });

    const meta = await readVideoMeta(mov);

    expect(meta.createdAt).toBe(Date.UTC(2026, 6, 14, 12));
    expect(meta.tzOffsetMin).toBe(540);
  });

  it('returns no creation time when the container has none', async () => {
    // prd 3.1.6: the caller falls back to File.lastModified
    const mp4 = await makeVideo({
      container: 'mp4',
      width: 32,
      height: 32,
      metadata: { creationTime: null },
    });

    const meta = await readVideoMeta(mp4);

    expect(meta.createdAt).toBeNull();
    expect(meta.gps).toBeNull();
  });

  it('raises E_DECODE_FAILED when the file is not a video container', async () => {
    // prd §4 E_DECODE_FAILED
    const error: unknown = await readVideoMeta(new Blob([new Uint8Array(256).fill(3)])).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('E_DECODE_FAILED');
  });
  it('disposes the input when reading the container fails', async () => {
    // reels-conventions §4: resources are released on error
    const dispose = vi.spyOn(Input.prototype, 'dispose');

    await readVideoMeta(new Blob([new Uint8Array(256).fill(3)])).catch(() => undefined);

    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('returns the track data without date, GPS or device when the metadata tags cannot be read', async () => {
    // prd 3.1.6: unreadable tags are not fatal; the caller falls back to File.lastModified
    const mp4 = await makeVideo({
      container: 'mp4',
      width: 48,
      height: 32,
      metadataFormat: 'udta',
      metadata: { creationTime: new Date(BASE_MS), raw: { '©xyz': '-33.8688+151.2093/' } },
    });
    vi.spyOn(Input.prototype, 'getMetadataTags').mockRejectedValue(new Error('bad tags'));

    const meta = await readVideoMeta(mp4);

    expect(meta).toMatchObject({
      createdAt: null,
      tzOffsetMin: null,
      gps: null,
      device: null,
      widthPx: 48,
      heightPx: 32,
    });
  });
});

describe('parseIso6709', () => {
  it('parses decimal degrees when altitude and slash follow', () => {
    // prd 3.1.5: location atom
    expect(parseIso6709('+48.8577+002.2950+035.000/')).toEqual({ lat: 48.8577, lon: 2.295 });
  });

  it('parses degrees and decimal minutes when the integer part has DDMM digits', () => {
    const p = parseIso6709('+4851.462+00217.700/');

    expect(p?.lat).toBeCloseTo(48 + 51.462 / 60, 9);
    expect(p?.lon).toBeCloseTo(2 + 17.7 / 60, 9);
  });

  it('parses degrees, minutes and seconds when the integer part has DDMMSS digits', () => {
    const p = parseIso6709('-334512.5-0702030/');

    expect(p?.lat).toBeCloseTo(-(33 + 45 / 60 + 12.5 / 3600), 9);
    expect(p?.lon).toBeCloseTo(-(70 + 20 / 60 + 30 / 3600), 9);
  });

  it('reads plain degrees when the degrees are not zero-padded', () => {
    // Android writers sometimes omit the zero padding of the longitude
    expect(parseIso6709('+41.40+2.17/')).toEqual({ lat: 41.4, lon: 2.17 });
    expect(parseIso6709('+5.5-73.25/')).toEqual({ lat: 5.5, lon: -73.25 });
  });

  it('returns null when the point is malformed, out of range or (0, 0)', () => {
    expect(parseIso6709('')).toBeNull();
    expect(parseIso6709('48.85+2.29')).toBeNull();
    expect(parseIso6709('+123.0+002.0/')).toBeNull(); // 3 integer lat digits
    expect(parseIso6709('+48.0+0217.0/')).toBeNull(); // 4 integer lon digits
    expect(parseIso6709('+95.0+002.0/')).toBeNull();
    expect(parseIso6709('+4875.0+00217.0/')).toBeNull(); // minutes ≥ 60
    expect(parseIso6709('+485075+0021700/')).toBeNull(); // seconds ≥ 60
    expect(parseIso6709('+00.0000+000.0000/')).toBeNull();
  });
});
