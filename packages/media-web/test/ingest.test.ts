import {
  AppError,
  MAX_PHOTO_BYTES,
  MAX_PHOTO_PIXELS,
  MAX_VIDEO_BYTES,
  type MediaItem,
} from '@trip-pack/core';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { browserOffsetMin, ingest, wallInBrowserZone } from '../src/ingest';
import { PARTIAL_HASH_CHUNK_BYTES } from '../src/partialHash';
import type { PickedFile } from '../src/pick';
import {
  BASE_MS,
  fileOf,
  makeHeic,
  makeJpeg,
  makePng,
  makeVideo,
  picked,
  withFakeSize,
} from './fixtures/media';

const H = 3_600_000;
const DAY = 24 * H;
/** Browser zone pinned by `vitest.config.ts` (playwright `contextOptions.timezoneId`). */
const PINNED_ZONE = 'Europe/Berlin';
const IN_PINNED_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone === PINNED_ZONE;

type Fixtures = {
  exifWithOffset: Blob;
  exifNoOffset: Blob;
  noDate: Blob;
  heic: Blob;
  iphoneMov: Blob;
  androidMp4: Blob;
};

let fx: Fixtures;

beforeAll(async () => {
  fx = {
    // 2026-07-14 18:30 at +02:00 = 16:30 UTC
    exifWithOffset: await makeJpeg(40, 30, {
      make: 'TestCam',
      model: 'X1',
      orientation: 6,
      dateTimeOriginal: '2026:07:14 18:30:00',
      offsetTimeOriginal: '+02:00',
      gps: { lat: 41.5, lon: 2.5 },
    }),
    // 2026-07-15 08:00 local wall time, zone unknown
    exifNoOffset: await makeJpeg(40, 30, { dateTimeOriginal: '2026:07:15 08:00:00' }),
    noDate: await makePng(20, 10),
    heic: makeHeic({
      width: 400,
      height: 300,
      rotationDeg: 90,
      exif: {
        orientation: 6,
        dateTimeOriginal: '2026:07:16 10:00:00',
        offsetTimeOriginal: '+02:00',
      },
    }),
    iphoneMov: await makeVideo({
      container: 'mov',
      width: 64,
      height: 32,
      rotation: 90,
      metadataFormat: 'mdta',
      metadata: {
        creationTime: new Date(BASE_MS + 30 * H),
        raw: {
          'com.apple.quicktime.location.ISO6709': '+41.3851+002.1734/',
          'com.apple.quicktime.creationdate': '2026-07-15T20:00:00+0200',
        },
      },
    }),
    // mvhd 2026-07-14 14:00 UTC, no offset
    androidMp4: await makeVideo({
      container: 'mp4',
      width: 48,
      height: 32,
      metadataFormat: 'udta',
      metadata: { creationTime: new Date(BASE_MS + 2 * H), raw: { '©xyz': '+41.40+002.17/' } },
    }),
  };
});

function byName(items: ReadonlyArray<MediaItem>, name: string): MediaItem {
  const item = items.find((i) => i.fileName === name);
  if (!item) throw new Error(`no item ${name}`);
  return item;
}

async function errorOf(promise: Promise<unknown>): Promise<AppError> {
  const e: unknown = await promise.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(AppError);
  return e as AppError;
}

/** `count` PNGs of equal size and distinct content (index in the last 4 bytes). */
async function uniquePngs(
  count: number,
  lastModifiedOf: (i: number) => number = (i) => BASE_MS - i,
): Promise<PickedFile[]> {
  const png = new Uint8Array(await fx.noDate.arrayBuffer());
  return Array.from({ length: count }, (_, i) => {
    const tail = new Uint8Array(4);
    new DataView(tail.buffer).setUint32(0, i);
    return picked(new File([png, tail], `p${String(i)}.png`, { lastModified: lastModifiedOf(i) }));
  });
}

describe('ingest — capturedAt sources', () => {
  it('uses the EXIF time and offset as the exact instant when OffsetTimeOriginal is present', async () => {
    // prd 3.1.5, prd 3.1.6
    const result = await ingest([picked(fileOf(fx.exifWithOffset, 'IMG_1.JPG'), 'Trip/IMG_1.JPG')]);

    const item = byName(result.items, 'IMG_1.JPG');
    expect(item).toMatchObject({
      kind: 'photo',
      format: 'jpeg',
      capturedAt: Date.UTC(2026, 6, 14, 16, 30),
      capturedAtSource: 'exif',
      tzOffsetMin: 120,
      device: 'TestCam X1',
      width: 30, // orientation 6 swaps 40×30
      height: 40,
      features: null,
      id: `Trip/IMG_1.JPG:${String(fx.exifWithOffset.size)}:${String(BASE_MS)}`,
      relativePath: 'Trip/IMG_1.JPG',
    });
    expect(item.gps?.lat).toBeCloseTo(41.5, 6);
    expect(result.files.get(item.id)?.name).toBe('IMG_1.JPG');
    expect(result.undated).toEqual([]);
  });

  it('reads the EXIF time as local wall time when OffsetTimeOriginal is absent', async () => {
    // prd 3.1.6: 2026-07-15 08:00 wall at UTC+3 (injected browser offset) = 05:00 UTC
    const result = await ingest([picked(fileOf(fx.exifNoOffset, 'IMG_2.JPG'))], {
      offsetResolver: () => 180,
    });

    expect(byName(result.items, 'IMG_2.JPG')).toMatchObject({
      capturedAt: Date.UTC(2026, 6, 15, 5),
      capturedAtSource: 'exif',
      tzOffsetMin: null,
    });
  });

  it('honours an injected offsetResolver at the capture instant when the EXIF offset is absent', async () => {
    // prd 3.1.6: the same resolver drives capturedAt and dateRange (prd 3.1.7)
    const result = await ingest([picked(fileOf(fx.exifNoOffset, 'IMG_2.JPG'))], {
      offsetResolver: () => -300,
    });

    expect(byName(result.items, 'IMG_2.JPG').capturedAt).toBe(Date.UTC(2026, 6, 15, 13));
  });

  it('falls back to File.lastModified and marks the item undated when there is no date', async () => {
    // prd 3.1.6
    const result = await ingest([picked(fileOf(fx.noDate, 'shot.png', BASE_MS + 5 * H))]);

    const item = byName(result.items, 'shot.png');
    expect(item).toMatchObject({
      capturedAt: BASE_MS + 5 * H,
      capturedAtSource: 'fileModified',
      tzOffsetMin: null,
      device: null,
      width: 20,
      height: 10,
    });
    expect(result.undated).toEqual([item.id]);
  });

  it('uses the Apple creation date, rotation and location when the MOV has them', async () => {
    // prd 3.1.5, prd 3.1.6: container creation time
    const result = await ingest([picked(fileOf(fx.iphoneMov, 'IMG_3.MOV'))]);

    const item = byName(result.items, 'IMG_3.MOV');
    expect(item).toMatchObject({
      kind: 'video',
      format: 'mov',
      capturedAt: BASE_MS + 30 * H,
      capturedAtSource: 'container',
      tzOffsetMin: 120,
      width: 32,
      height: 64,
    });
    expect(item.gps?.lat).toBeCloseTo(41.3851, 6);
    expect(item.kind === 'video' && item.durationSec > 0).toBe(true);
  });

  it('uses the mvhd creation time and ©xyz location when the MP4 has no Apple keys', async () => {
    // prd 3.1.5, prd 3.1.6
    const result = await ingest([picked(fileOf(fx.androidMp4, 'VID_4.mp4'))]);

    const item = byName(result.items, 'VID_4.mp4');
    expect(item).toMatchObject({
      kind: 'video',
      format: 'mp4',
      capturedAtSource: 'container',
      capturedAt: BASE_MS + 2 * H,
      tzOffsetMin: null,
    });
    expect(item.gps?.lat).toBeCloseTo(41.4, 6);
  });

  it('returns items in capture order when picked in another order', async () => {
    // prd 3.1.3: capture order is the order of the trip
    const files = [
      picked(fileOf(fx.noDate, 'late.png', BASE_MS + 100 * H)),
      picked(fileOf(fx.exifWithOffset, 'early.jpg')),
    ];

    const result = await ingest(files);

    expect(result.items.map((i) => i.fileName)).toEqual(['early.jpg', 'late.png']);
  });

  it('takes the HEIC size from ispe + irot when EXIF Orientation is also set', async () => {
    // prd 2.2: size after orientation, applied once
    const result = await ingest([picked(fileOf(fx.heic, 'IMG_5.HEIC'))]);

    expect(result.items[0]).toMatchObject({
      format: 'heic',
      width: 300,
      height: 400,
      capturedAtSource: 'exif',
      capturedAt: Date.UTC(2026, 6, 16, 8),
    });
  });

  it('excludes an AVIF named .heic as decode_failed with "Not a HEIF image"', async () => {
    // prd 3.1.2: AVIF is not an accepted format (T5 re-review)
    const avif = makeHeic({ width: 8, height: 8, compatibleBrands: ['avif', 'mif1', 'miaf'] });

    const result = await ingest([
      picked(fileOf(avif, 'IMG_7.HEIC')),
      picked(fileOf(fx.exifWithOffset, 'IMG_8.JPG')),
    ]);
    const avifItem = result.items.find((i) => i.fileName === 'IMG_7.HEIC');

    expect(result.excluded).toContainEqual({ itemId: avifItem?.id, reason: 'decode_failed' });
    const error = result.itemErrors.find((e) => e.itemId === avifItem?.id)?.error;
    expect(error?.code).toBe('E_DECODE_FAILED');
    expect(error?.message).toBe('Not a HEIF image');
  });

  it('uses the sniffed container when the extension lies', async () => {
    // prd 3.1.5
    const result = await ingest([picked(fileOf(fx.heic, 'IMG_6.JPG'))]);

    expect(result.items[0]).toMatchObject({ format: 'heic', width: 300 });
  });
});

describe('ingest — file types', () => {
  it('counts other types and skips OS sidecars silently when mixed with media', async () => {
    // prd 3.1.2
    const files: PickedFile[] = [
      picked(fileOf(fx.exifWithOffset, 'IMG_1.JPG')),
      picked(fileOf(fx.exifWithOffset, '._IMG_1.JPG')),
      picked(fileOf(new Blob(['x']), '.DS_Store')),
      picked(fileOf(new Blob(['x']), 'Thumbs.db')),
      picked(fileOf(new Blob(['x']), 'desktop.ini')),
      picked(fileOf(new Blob(['x']), 'notes.txt')),
      picked(fileOf(new Blob(['x']), 'IMG_1.DNG')),
    ];

    const result = await ingest(files);

    expect(result.items).toHaveLength(1);
    expect(result.skippedOtherCount).toBe(2);
    expect(result.skippedSystemCount).toBe(4);
  });

  it('skips files as system when they are dot-files or inside dot-folders', async () => {
    // prd 3.1.2
    const files: PickedFile[] = [
      picked(fileOf(fx.exifWithOffset, 'IMG_1.jpg'), 'DCIM/Camera/IMG_1.jpg'),
      picked(fileOf(fx.exifNoOffset, '123.jpg'), 'DCIM/.thumbnails/123.jpg'),
      picked(fileOf(fx.exifNoOffset, '.trashed-1-IMG_2.jpg'), 'DCIM/Camera/.trashed-1-IMG_2.jpg'),
    ];

    const result = await ingest(files);

    expect(result.items.map((i) => i.fileName)).toEqual(['IMG_1.jpg']);
    expect(result.skippedSystemCount).toBe(2);
    expect(result.skippedOtherCount).toBe(0);
  });

  it('skips videos as other types when acceptVideo is false', async () => {
    // prd 3.1.2: photo-only release (FEATURES.video off)
    const files: PickedFile[] = [
      picked(fileOf(fx.exifWithOffset, 'IMG_1.JPG')),
      picked(fileOf(fx.androidMp4, 'VID_1.mp4')),
    ];

    const result = await ingest(files, { acceptVideo: false });

    expect(result.items.map((i) => i.fileName)).toEqual(['IMG_1.JPG']);
    expect(result.files.size).toBe(1);
    expect(result.skippedOtherCount).toBe(1);
  });

  it('throws E_NO_VALID_MEDIA when only videos are picked and acceptVideo is false', async () => {
    // prd 3.1.2, prd §4
    const error = await errorOf(
      ingest([picked(fileOf(fx.androidMp4, 'VID_1.mp4'))], { acceptVideo: false }),
    );

    expect(error.code).toBe('E_NO_VALID_MEDIA');
  });

  it('ignores the second pick when the same file is picked twice', async () => {
    // prd 3.1.1: a folder dropped twice is not a duplicate of itself
    const file = fileOf(fx.exifWithOffset, 'IMG_1.JPG');

    const result = await ingest([picked(file), picked(file)]);

    expect(result.items).toHaveLength(1);
    expect(result.excluded).toEqual([]);
  });
});

describe('ingest — size limits', () => {
  it('excludes a photo as unsupported with E_FILE_TOO_LARGE when it exceeds 50 MiB', async () => {
    // prd 3.1.3: photo ≤ 50 MiB
    const big = withFakeSize(fileOf(fx.exifWithOffset, 'huge.jpg'), MAX_PHOTO_BYTES + 1);

    const result = await ingest([picked(big), picked(fileOf(fx.exifNoOffset, 'ok.jpg'))]);

    const bigItem = byName(result.items, 'huge.jpg');
    expect(result.excluded).toEqual([{ itemId: bigItem.id, reason: 'unsupported' }]);
    expect(result.itemErrors).toHaveLength(1);
    expect(result.itemErrors[0]?.itemId).toBe(bigItem.id);
    expect(result.itemErrors[0]?.error.code).toBe('E_FILE_TOO_LARGE');
    expect(result.itemErrors[0]?.error.severity).toBe('item');
  });

  it('keeps a photo without an item error when its size equals exactly 50 MiB', async () => {
    // prd 3.1.3: the limit is inclusive
    const edge = withFakeSize(fileOf(fx.exifNoOffset, 'edge.jpg'), MAX_PHOTO_BYTES);

    const result = await ingest([picked(edge)]);

    expect(byName(result.items, 'edge.jpg').width).toBe(40);
    expect(result.excluded).toEqual([]);
    expect(result.itemErrors).toEqual([]);
  });

  it('reads only the EXIF date of an oversize photo, in small chunks', async () => {
    // prd 3.1.3: size is checked first; prd 3.1.7 needs the capture date; prd 3.13 no whole read
    const big = withFakeSize(
      fileOf(fx.exifWithOffset, 'huge.jpg', BASE_MS + H),
      MAX_PHOTO_BYTES + 1,
    );
    const slice = vi.spyOn(big, 'slice');

    const result = await ingest([picked(big), picked(fileOf(fx.exifNoOffset, 'ok.jpg'))]);

    const ranges = slice.mock.calls.map(([start = 0, end = big.size]) => end - start);
    expect(Math.max(...ranges)).toBeLessThanOrEqual(1024 * 1024);
    expect(byName(result.items, 'huge.jpg')).toMatchObject({
      capturedAtSource: 'exif',
      capturedAt: Date.UTC(2026, 6, 14, 16, 30),
      tzOffsetMin: 120,
      device: null,
      gps: null,
      width: 0,
      height: 0,
    });
  });

  it('does not read anything of a video when it exceeds 8 GiB', async () => {
    // prd 3.1.3: the item is minimal and dated by File.lastModified
    const big = withFakeSize(fileOf(fx.androidMp4, 'huge.mp4', BASE_MS + H), MAX_VIDEO_BYTES + 1);
    const slice = vi.spyOn(big, 'slice');

    const result = await ingest([picked(big), picked(fileOf(fx.exifNoOffset, 'ok.jpg'))]);

    expect(slice).not.toHaveBeenCalled();
    expect(byName(result.items, 'huge.mp4')).toMatchObject({
      capturedAtSource: 'fileModified',
      capturedAt: BASE_MS + H,
      width: 0,
    });
  });

  it('excludes a video as unsupported with E_FILE_TOO_LARGE when it exceeds 8 GiB', async () => {
    // prd 3.1.3: video ≤ 8 GiB
    const big = withFakeSize(fileOf(fx.androidMp4, 'huge.mp4'), MAX_VIDEO_BYTES + 1);

    const result = await ingest([picked(big), picked(fileOf(fx.exifWithOffset, 'a.jpg'))]);

    const bigItem = byName(result.items, 'huge.mp4');
    expect(result.excluded).toEqual([{ itemId: bigItem.id, reason: 'unsupported' }]);
    expect(result.itemErrors.map((e) => e.error.code)).toEqual(['E_FILE_TOO_LARGE']);
  });

  it('does not raise E_FILE_TOO_LARGE when a video is exactly 8 GiB', async () => {
    // prd 3.1.3: the limit is inclusive
    const edge = withFakeSize(fileOf(fx.androidMp4, 'edge.mp4'), MAX_VIDEO_BYTES);

    const result = await ingest([picked(edge), picked(fileOf(fx.exifWithOffset, 'a.jpg'))]);

    const edgeItem = byName(result.items, 'edge.mp4');
    expect(result.itemErrors.map((e) => e.error.code)).not.toContain('E_FILE_TOO_LARGE');
    expect(result.excluded).not.toContainEqual({ itemId: edgeItem.id, reason: 'unsupported' });
  });
});

/** PNG header declaring `width × height` without any pixel data (a decompression bomb in size). */
async function pngDeclaring(width: number, height: number): Promise<Blob> {
  const bytes = new Uint8Array(await (await makePng(2, 2)).arrayBuffer());
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return new Blob([bytes]);
}

describe('ingest — hostile files', () => {
  it('excludes a tiny file that declares gigapixels as unsupported', async () => {
    // prd 3.26.1
    const bomb = fileOf(await pngDeclaring(60_000, 60_000), 'bomb.png');

    const result = await ingest([picked(bomb), picked(fileOf(fx.noDate, 'ok.png'))]);

    const id = byName(result.items, 'bomb.png').id;
    expect(result.excluded).toEqual([{ itemId: id, reason: 'unsupported' }]);
    expect(result.itemErrors[0]?.error.code).toBe('E_FILE_TOO_LARGE');
  });

  it('accepts a photo of exactly the pixel limit and rejects one row more', async () => {
    // prd 3.26.1: the limit is inclusive
    const edge = fileOf(await pngDeclaring(MAX_PHOTO_PIXELS / 10_000, 10_000), 'edge.png');
    const over = fileOf(await pngDeclaring(MAX_PHOTO_PIXELS / 10_000, 10_001), 'over.png');

    const result = await ingest([picked(edge), picked(over)]);

    expect(result.excluded.map((e) => e.itemId)).toEqual([byName(result.items, 'over.png').id]);
  });

  it.each([
    ['a script', '<script>alert(1)</script>'],
    ['an SVG with a script', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'],
    ['a Windows executable', `MZ${'\0'.repeat(200)}`],
  ])('excludes %s renamed to .jpg as decode_failed', async (_, content) => {
    // prd 3.26.4
    const fake = fileOf(new Blob([content]), 'photo.jpg');

    const result = await ingest([picked(fake), picked(fileOf(fx.noDate, 'ok.png'))]);

    const id = byName(result.items, 'photo.jpg').id;
    expect(result.excluded).toEqual([{ itemId: id, reason: 'decode_failed' }]);
    expect(result.itemErrors[0]?.error.message).toBe('Not a photo');
  });
});

describe('ingest — 3000 limit', () => {
  it('keeps the first 3000 by capture order and warns E_TOO_MANY_FILES when 3001 remain', async () => {
    // prd 3.1.3 + prd §4 E_TOO_MANY_FILES (warning, extras dropped)
    const files = await uniquePngs(3001); // p0 is the latest capture

    const result = await ingest(files, { concurrency: 8 });

    expect(result.items).toHaveLength(3000);
    expect(result.droppedOverLimitCount).toBe(1);
    expect(result.items.some((i) => i.fileName === 'p0.png')).toBe(false);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]?.code).toBe('E_TOO_MANY_FILES');
    expect(result.warnings[0]?.details).toMatchObject({ total: 3001, kept: 3000, limit: 3000 });
  }, 180_000);

  it('does not warn when an exact copy brings the picked count to 3001', async () => {
    // prd 3.1.3: the limit applies last, after exact duplicates (prd 3.1.4)
    const files = await uniquePngs(3000);
    const original = files[5];
    if (!original) throw new Error('fixture');
    const copy = new File([original.file], original.file.name, { lastModified: BASE_MS + H });
    files.push(picked(copy, `copy/${copy.name}`));

    const result = await ingest(files, { concurrency: 8 });

    const originalId = result.items.find((i) => i.relativePath === 'p5.png')?.id;
    const copyId = result.items.find((i) => i.relativePath === 'copy/p5.png')?.id;
    expect(result.warnings).toEqual([]);
    expect(result.droppedOverLimitCount).toBe(0);
    expect(result.excluded).toEqual([
      { itemId: copyId, reason: 'exact_duplicate', duplicateOf: originalId },
    ]);
  }, 180_000);

  it('reports N analysable items in E_TOO_MANY_FILES when some are out of range', async () => {
    // prd 3.1.3 + prd §4: details.total = analysable items after dateRange (prd 3.1.7)
    const files = await uniquePngs(3002, (i) => (i === 3001 ? BASE_MS - 30 * DAY : BASE_MS - i));
    const dateRange = { fromWallMs: Date.UTC(2026, 6, 1), toWallMs: Date.UTC(2026, 6, 31) };

    const result = await ingest(files, { concurrency: 8, dateRange, offsetResolver: () => 0 });

    expect(result.excluded).toEqual([
      { itemId: byName(result.items, 'p3001.png').id, reason: 'out_of_range' },
    ]);
    expect(result.droppedOverLimitCount).toBe(1);
    expect(result.warnings.map((w) => w.code)).toEqual(['E_TOO_MANY_FILES']);
    expect(result.warnings[0]?.details).toMatchObject({ total: 3001, kept: 3000 });
  }, 180_000);
});

describe('ingest — exact duplicates', () => {
  it('keeps the earliest copy and excludes the others as exact_duplicate when bytes match', async () => {
    // prd 3.1.4: same size + same head/tail hash; tie on capturedAt → shortest path
    const files = [
      picked(fileOf(fx.exifWithOffset, 'IMG_1.JPG', BASE_MS + 1), 'Trip/backup/IMG_1.JPG'),
      picked(fileOf(fx.exifWithOffset, 'IMG_1.JPG', BASE_MS + 2), 'Trip/IMG_1.JPG'),
      picked(fileOf(fx.exifWithOffset, 'IMG_1 (1).JPG', BASE_MS + 3), 'Trip/old/IMG_1 (1).JPG'),
      picked(fileOf(fx.exifNoOffset, 'IMG_2.JPG')),
    ];

    const result = await ingest(files);

    const keeper = result.items.find((i) => i.relativePath === 'Trip/IMG_1.JPG');
    expect(keeper).toBeDefined();
    const dupIds = result.items
      .filter((i) => i.relativePath !== 'Trip/IMG_1.JPG' && i.fileName !== 'IMG_2.JPG')
      .map((i) => i.id);
    expect(result.excluded).toHaveLength(2);
    expect(result.excluded).toEqual(
      expect.arrayContaining(
        dupIds.map((itemId) => ({ itemId, reason: 'exact_duplicate', duplicateOf: keeper?.id })),
      ),
    );
  });

  it('keeps the copy with the earliest capturedAt when it has a longer path', async () => {
    // prd 3.1.4: earliest capturedAt wins before the path tie-break
    const png = new Uint8Array(await fx.noDate.arrayBuffer());
    const files = [
      picked(new File([png], 'a.png', { lastModified: BASE_MS + H }), 'a.png'),
      picked(new File([png], 'a.png', { lastModified: BASE_MS }), 'deep/folder/a.png'),
    ];

    const result = await ingest(files);

    const keeper = byName(
      result.items.filter((i) => i.relativePath.startsWith('deep')),
      'a.png',
    );
    expect(result.excluded).toEqual([
      {
        itemId: result.items.find((i) => i.relativePath === 'a.png')?.id,
        reason: 'exact_duplicate',
        duplicateOf: keeper.id,
      },
    ]);
  });
});

describe('ingest — hashing failures', () => {
  it('excludes the copy as decode_failed and continues when it becomes unreadable while hashing', async () => {
    // prd 3.1.4 + prd §4 E_DECODE_FAILED: a read failure never aborts ingest
    const png = new Uint8Array(await fx.noDate.arrayBuffer());
    const good = new File([png], 'a.png', { lastModified: BASE_MS });
    const gone = new File([png], 'b.png', { lastModified: BASE_MS + 1 });
    const realSlice = gone.slice.bind(gone);
    // Only the hash tail read (single-argument slice) fails; metadata reads still work.
    vi.spyOn(gone, 'slice').mockImplementation((start?: number, end?: number) =>
      end === undefined
        ? ({
            arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')),
          } as unknown as Blob)
        : realSlice(start, end),
    );

    const result = await ingest([picked(good), picked(gone)]);

    const goneItem = byName(result.items, 'b.png');
    expect(result.excluded).toEqual([{ itemId: goneItem.id, reason: 'decode_failed' }]);
    expect(result.itemErrors.map((e) => e.error.code)).toEqual(['E_DECODE_FAILED']);
    expect(result.itemErrors[0]?.error.message).toBe('File could not be read for hashing');
    expect(goneItem.width).toBe(20); // metadata was read before hashing failed
    expect(png.length).toBeLessThan(PARTIAL_HASH_CHUNK_BYTES);
  });

  it('throws E_INTERNAL when the SHA-256 digest fails for a same-size pair', async () => {
    // prd §4 E_INTERNAL, reels-conventions §3: an unexpected hashing failure is a run failure
    const png = new Uint8Array(await fx.noDate.arrayBuffer());
    const files = [
      picked(new File([png], 'a.png', { lastModified: BASE_MS })),
      picked(new File([png], 'b.png', { lastModified: BASE_MS + 1 })),
    ];
    const digest = vi
      .spyOn(crypto.subtle, 'digest')
      .mockRejectedValue(new DOMException('boom', 'OperationError'));

    try {
      const error = await errorOf(ingest(files));

      expect(error.code).toBe('E_INTERNAL');
      expect(digest).toHaveBeenCalled();
    } finally {
      digest.mockRestore();
    }
  });
});

describe('ingest — dateRange', () => {
  it('keeps an item when its local wall time equals the upper bound', async () => {
    // prd 3.1.7: inclusive range on local wall time; the JPEG is 18:30 wall (own +02:00)
    const dateRange = {
      fromWallMs: Date.UTC(2026, 6, 14),
      toWallMs: Date.UTC(2026, 6, 14, 18, 30),
    };

    const result = await ingest([picked(fileOf(fx.exifWithOffset, 'in.jpg'))], {
      dateRange,
      offsetResolver: () => 180,
    });

    expect(result.excluded).toEqual([]);
    expect(result.items.map((i) => i.fileName)).toEqual(['in.jpg']);
  });

  it('excludes an item as out_of_range when its wall time is before the lower bound', async () => {
    // prd 3.1.7: the MP4 is 14:00 UTC without an offset → 17:00 wall at the browser's +03:00,
    // 1 ms before the range start
    const files = [
      picked(fileOf(fx.exifWithOffset, 'in.jpg')),
      picked(fileOf(fx.androidMp4, 'out.mp4')),
    ];
    const dateRange = {
      fromWallMs: Date.UTC(2026, 6, 14, 17, 0, 0, 1),
      toWallMs: Date.UTC(2026, 6, 14, 19),
    };

    const result = await ingest(files, { dateRange, offsetResolver: () => 180 });

    expect(result.excluded).toEqual([
      { itemId: byName(result.items, 'out.mp4').id, reason: 'out_of_range' },
    ]);
  });

  it('keeps an EXIF photo without offset when the injected zone puts its wall time in range', async () => {
    // prd 3.1.6 + 3.1.7: capturedAt and dateRange use one offset source, so the EXIF wall time
    // (2026-07-15 08:00) is in range in any real browser zone
    const dateRange = { fromWallMs: Date.UTC(2026, 6, 15, 8), toWallMs: Date.UTC(2026, 6, 15, 8) };

    const result = await ingest([picked(fileOf(fx.exifNoOffset, 'in.jpg'))], {
      dateRange,
      offsetResolver: () => 840,
    });

    expect(result.excluded).toEqual([]);
  });

  it('marks a dated oversize photo outside the range out_of_range, not unsupported', async () => {
    // prd 3.1.7: out_of_range takes precedence over item errors when the capture date is known
    const big = withFakeSize(fileOf(fx.exifWithOffset, 'huge.jpg'), MAX_PHOTO_BYTES + 1);
    const dateRange = { fromWallMs: Date.UTC(2026, 6, 15), toWallMs: Date.UTC(2026, 6, 16) };

    const result = await ingest([picked(big), picked(fileOf(fx.exifNoOffset, 'in.jpg'))], {
      dateRange,
      offsetResolver: () => 0,
    });

    expect(result.excluded).toEqual([
      { itemId: byName(result.items, 'huge.jpg').id, reason: 'out_of_range' },
    ]);
    expect(result.itemErrors).toEqual([]);
  });

  it('keeps the item error of a broken file when it is undated and outside the range', async () => {
    // prd 3.1.7: File.lastModified is not a capture date, so the decode error is reported
    const junk = fileOf(new Blob([new Uint8Array(200).fill(9)]), 'broken.jpg', BASE_MS - 48 * H);
    const dateRange = { fromWallMs: Date.UTC(2026, 6, 14), toWallMs: Date.UTC(2026, 6, 16) };

    const result = await ingest([picked(junk), picked(fileOf(fx.exifWithOffset, 'in.jpg'))], {
      dateRange,
      offsetResolver: () => 0,
    });

    expect(result.excluded).toEqual([
      { itemId: byName(result.items, 'broken.jpg').id, reason: 'decode_failed' },
    ]);
    expect(result.itemErrors.map((e) => e.error.code)).toEqual(['E_DECODE_FAILED']);
  });
});

describe('ingest — failures', () => {
  it('excludes a photo as decode_failed with E_DECODE_FAILED when it is unreadable', async () => {
    // prd §4 E_DECODE_FAILED (item excluded, run continues); prd 3.1.6 falls back to lastModified
    const junk = fileOf(new Blob([new Uint8Array(200).fill(9)]), 'broken.jpg', BASE_MS + H);

    const result = await ingest([picked(junk), picked(fileOf(fx.exifWithOffset, 'ok.jpg'))]);

    const broken = byName(result.items, 'broken.jpg');
    expect(broken.capturedAtSource).toBe('fileModified');
    expect(result.excluded).toEqual([{ itemId: broken.id, reason: 'decode_failed' }]);
    expect(result.itemErrors.map((e) => e.error.code)).toEqual(['E_DECODE_FAILED']);
    expect(result.undated).toEqual([]);
  });

  it('excludes a video as decode_failed when its container is unreadable', async () => {
    // prd §4 E_DECODE_FAILED
    const junk = fileOf(new Blob([new Uint8Array(300).fill(4)]), 'broken.mov');

    const result = await ingest([picked(junk), picked(fileOf(fx.exifWithOffset, 'ok.jpg'))]);

    expect(result.excluded).toEqual([
      { itemId: byName(result.items, 'broken.mov').id, reason: 'decode_failed' },
    ]);
    expect(result.itemErrors.map((e) => e.error.code)).toEqual(['E_DECODE_FAILED']);
  });

  it('throws E_NO_VALID_MEDIA when nothing is left', async () => {
    // prd 3.1.8
    const files = [picked(fileOf(new Blob(['x']), 'notes.txt'))];

    const error = await errorOf(ingest(files));

    expect(error.code).toBe('E_NO_VALID_MEDIA');
    expect(error.severity).toBe('blocking');
  });

  it('reports skipped system files in E_NO_VALID_MEDIA details when the root is a dot-folder', async () => {
    // prd 3.1.2 + 3.1.8: a dot-prefixed root folder makes every file a system file
    const files = [picked(fileOf(fx.exifWithOffset, 'a.jpg'), '.trip/a.jpg')];

    const error = await errorOf(ingest(files));

    expect(error.code).toBe('E_NO_VALID_MEDIA');
    expect(error.details).toMatchObject({ accepted: 0, skippedSystem: 1, skippedOther: 0 });
  });

  it('throws E_NO_VALID_MEDIA when every item is excluded', async () => {
    // prd 3.1.8
    const files = [picked(fileOf(fx.exifWithOffset, 'a.jpg'))];

    const error = await errorOf(ingest(files, { dateRange: { fromWallMs: 0, toWallMs: 1 } }));

    expect(error.code).toBe('E_NO_VALID_MEDIA');
  });
});

describe('ingest — cancellation', () => {
  it('throws E_CANCELLED when the signal is aborted before the start', async () => {
    // prd §4 E_CANCELLED
    const controller = new AbortController();
    controller.abort();

    const error = await errorOf(
      ingest([picked(fileOf(fx.exifWithOffset, 'a.jpg'))], { signal: controller.signal }),
    );

    expect(error.code).toBe('E_CANCELLED');
  });

  it('throws E_CANCELLED when aborted during the metadata phase', async () => {
    // prd §4 E_CANCELLED: checked between files
    const controller = new AbortController();
    const files = [
      picked(fileOf(fx.exifWithOffset, 'a.jpg')),
      picked(fileOf(fx.exifNoOffset, 'b.jpg')),
      picked(fileOf(fx.noDate, 'c.png')),
    ];
    const seen: number[] = [];

    const error = await errorOf(
      ingest(files, {
        concurrency: 1,
        signal: controller.signal,
        onProgress: (p) => {
          seen.push(p.done);
          if (p.phase === 'metadata' && p.done === 1) controller.abort();
        },
      }),
    );

    expect(error.code).toBe('E_CANCELLED');
    expect(seen).toEqual([1]);
  });

  it('throws E_CANCELLED when aborted during the hash phase', async () => {
    // prd §4 E_CANCELLED
    const controller = new AbortController();
    const files = await uniquePngs(3);
    const phases: string[] = [];

    const error = await errorOf(
      ingest(files, {
        concurrency: 1,
        signal: controller.signal,
        onProgress: (p) => {
          phases.push(`${p.phase}:${String(p.done)}`);
          if (p.phase === 'hash' && p.done === 1) controller.abort();
        },
      }),
    );

    expect(error.code).toBe('E_CANCELLED');
    expect(phases).toEqual(['metadata:1', 'metadata:2', 'metadata:3', 'hash:1']);
  });
});

describe('ingest — read errors', () => {
  function failingReads(name: string, error: Error): File {
    const file = fileOf(fx.exifNoOffset, name);
    vi.spyOn(file, 'slice').mockImplementation(
      () => ({ arrayBuffer: () => Promise.reject(error) }) as unknown as Blob,
    );
    return file;
  }

  it('maps a header read failure to E_DECODE_FAILED when it is a NotReadableError', async () => {
    // prd §4 E_DECODE_FAILED: the file vanished or became unreadable
    const gone = failingReads('gone.jpg', new DOMException('gone', 'NotReadableError'));

    const result = await ingest([picked(gone), picked(fileOf(fx.exifWithOffset, 'ok.jpg'))]);

    expect(result.excluded).toEqual([
      { itemId: byName(result.items, 'gone.jpg').id, reason: 'decode_failed' },
    ]);
    expect(result.itemErrors.map((e) => e.error.code)).toEqual(['E_DECODE_FAILED']);
  });

  it('reports E_INTERNAL, logs it once and continues when a read fails unexpectedly', async () => {
    // prd §4 E_INTERNAL, reels-conventions §3: a bug is logged once; the item is excluded
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const buggy = failingReads('bug.jpg', new TypeError('boom'));

    try {
      const result = await ingest([picked(buggy), picked(fileOf(fx.exifWithOffset, 'ok.jpg'))]);

      const item = byName(result.items, 'bug.jpg');
      expect(result.excluded).toEqual([{ itemId: item.id, reason: 'decode_failed' }]);
      expect(result.itemErrors).toHaveLength(1);
      expect(result.itemErrors[0]?.error.code).toBe('E_INTERNAL');
      expect(result.itemErrors[0]?.error.details).toEqual({ itemId: item.id });
      expect(log).toHaveBeenCalledTimes(1);
      expect(String(log.mock.calls[0]?.[0])).toContain(item.id);
    } finally {
      log.mockRestore();
    }
  });
});

describe('ingest — concurrency', () => {
  it.each([Number.NaN, 0, -2, Number.POSITIVE_INFINITY, 1.5])(
    'ingests every file when concurrency is %s',
    async (concurrency) => {
      // reels-conventions §4: bounded parallel reads; invalid values fall back to the default
      const files = [
        picked(fileOf(fx.exifWithOffset, 'a.jpg')),
        picked(fileOf(fx.exifNoOffset, 'b.jpg')),
      ];

      const result = await ingest(files, { concurrency });

      expect(result.items).toHaveLength(2);
    },
  );
});

describe('ingest — progress', () => {
  it('reports metadata progress up to the accepted count when no sizes are shared', async () => {
    const seen: string[] = [];
    const files = [picked(fileOf(fx.exifWithOffset, 'a.jpg')), picked(fileOf(fx.noDate, 'b.png'))];

    await ingest(files, {
      onProgress: (p) => seen.push(`${p.phase}:${String(p.done)}/${String(p.total)}`),
    });

    expect(seen).toEqual(['metadata:1/2', 'metadata:2/2']);
  });

  it('reports hash progress over the same-size files only when some sizes are shared', async () => {
    // prd 3.1.4: only same-size files are hashed
    const files = [...(await uniquePngs(2)), picked(fileOf(fx.exifWithOffset, 'other.jpg'))];
    const seen: string[] = [];

    await ingest(files, {
      concurrency: 1,
      onProgress: (p) => {
        if (p.phase === 'hash') seen.push(`${String(p.done)}/${String(p.total)}`);
      },
    });

    expect(seen).toEqual(['1/2', '2/2']);
  });
});

describe('wallInBrowserZone — injected resolver', () => {
  /** A zone at +01:00 that switches to +02:00 at `switchMs` (or back when `back` is true). */
  function zoneSwitchingAt(switchMs: number, back = false): (epochMs: number) => number {
    return (epochMs) => (epochMs < switchMs !== back ? 60 : 120);
  }

  it('subtracts the resolver offset when the offset is constant', () => {
    // prd 3.1.6
    expect(wallInBrowserZone(Date.UTC(2026, 6, 15, 8), () => 540)).toBe(Date.UTC(2026, 6, 14, 23));
  });

  it('moves a wall time forward by the gap when it falls into a spring-forward gap', () => {
    // 01:00 UTC switch +01 → +02: wall 02:30 never exists → read at +01:00 (= 03:30 at +02:00)
    const resolver = zoneSwitchingAt(Date.UTC(2026, 2, 29, 1));

    expect(wallInBrowserZone(Date.UTC(2026, 2, 29, 2, 30), resolver)).toBe(
      Date.UTC(2026, 2, 29, 1, 30),
    );
  });

  it('picks the earlier instant when a wall time falls into a fall-back overlap', () => {
    // 01:00 UTC switch +02 → +01: wall 02:30 happens at 00:30 UTC and at 01:30 UTC
    const resolver = zoneSwitchingAt(Date.UTC(2026, 9, 25, 1), true);

    expect(wallInBrowserZone(Date.UTC(2026, 9, 25, 2, 30), resolver)).toBe(
      Date.UTC(2026, 9, 25, 0, 30),
    );
  });

  it('uses the offset in force at the instant when the wall time is near but not in a transition', () => {
    const resolver = zoneSwitchingAt(Date.UTC(2026, 2, 29, 1));

    expect(wallInBrowserZone(Date.UTC(2026, 2, 29, 12), resolver)).toBe(Date.UTC(2026, 2, 29, 10));
  });
});

describe('browser zone pin', () => {
  it('runs the browser in Europe/Berlin when vitest.config pins the zone', () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(PINNED_ZONE);
  });
});

// Real-zone behaviour; only meaningful in the zone pinned by vitest.config.ts.
describe.runIf(IN_PINNED_ZONE)('real browser zone (Europe/Berlin)', () => {
  it('returns +120 from browserOffsetMin when the instant is in summer time', () => {
    expect(browserOffsetMin(Date.UTC(2026, 6, 15, 12))).toBe(120);
  });

  it('returns +60 from browserOffsetMin when the instant is in winter time', () => {
    expect(browserOffsetMin(Date.UTC(2026, 0, 15, 12))).toBe(60);
  });

  it('reads a summer wall time at UTC+2 when no resolver is given', () => {
    // prd 3.1.6
    expect(wallInBrowserZone(Date.UTC(2026, 6, 15, 8))).toBe(Date.UTC(2026, 6, 15, 6));
  });

  it('reads a winter wall time at UTC+1 when no resolver is given', () => {
    expect(wallInBrowserZone(Date.UTC(2026, 0, 15, 8))).toBe(Date.UTC(2026, 0, 15, 7));
  });

  it('moves 02:30 in the spring-forward gap to 01:30 UTC like Chromium local Date', () => {
    const wall = Date.UTC(2026, 2, 29, 2, 30);

    const instant = wallInBrowserZone(wall);

    expect(instant).toBe(Date.UTC(2026, 2, 29, 1, 30));
    expect(instant).toBe(new Date(2026, 2, 29, 2, 30).getTime());
  });

  it('reads 02:30 in the fall-back overlap as the earlier instant like Chromium local Date', () => {
    const wall = Date.UTC(2026, 9, 25, 2, 30);

    const instant = wallInBrowserZone(wall);

    expect(instant).toBe(Date.UTC(2026, 9, 25, 0, 30));
    expect(instant).toBe(new Date(2026, 9, 25, 2, 30).getTime());
  });

  it('reads an EXIF time without offset in the browser zone when no resolver is injected', async () => {
    // prd 3.1.6: 2026-07-15 08:00 Berlin summer time = 06:00 UTC
    const result = await ingest([picked(fileOf(fx.exifNoOffset, 'IMG_2.JPG'))]);

    expect(result.items[0]?.capturedAt).toBe(Date.UTC(2026, 6, 15, 6));
  });
});
