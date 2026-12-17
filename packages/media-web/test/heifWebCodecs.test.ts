import { AppError } from '@trip-pack/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Semaphore } from '../src/async';
import { readHeifMeta } from '../src/heifMeta';
import { decodeHeifWithWebCodecs, MAX_GRID_TILES } from '../src/heifWebCodecs';
import { type FakeDecoder, fakeVideoDecoder, isClosedFrame } from './fixtures/fakes';
import { buildHeif, HEVC_STREAMS, quadGrid } from './fixtures/heif';
import { quadrants } from './fixtures/pixels';

const S = HEVC_STREAMS;
/** irot 90 then imir axis 1 on the quad grid → upright quadrants (measured with libheif). */
const IROT_IMIR = [
  { type: 'irot', ccwDeg: 90 },
  { type: 'imir', axis: 1 },
] as const;

function codeOf(e: unknown): string | null {
  return e instanceof AppError ? e.code : null;
}

function reasonOf(e: unknown): unknown {
  return e instanceof AppError ? e.details?.reason : undefined;
}

async function decode(
  file: Blob,
  fake: FakeDecoder,
  options: Parameters<typeof decodeHeifWithWebCodecs>[3] = {},
  longSidePx = 512,
): Promise<ImageBitmap> {
  return decodeHeifWithWebCodecs(file, await readHeifMeta(file), longSidePx, {
    Decoder: fake.Decoder,
    ...options,
  });
}

/** Every frame the fake produced is closed and every decoder it created is closed. */
function expectReleased(fake: FakeDecoder): void {
  expect(fake.frames.every(isClosedFrame)).toBe(true);
  expect(fake.decoders.every((d) => d.state === 'closed')).toBe(true);
}

/** Grid of `rows × columns` red 64 px tiles. */
function redGrid(rows: number, columns: number, tiles = rows * columns): Blob {
  return buildHeif({
    primary: {
      kind: 'grid',
      rows,
      columns,
      widthPx: columns * 64,
      heightPx: rows * 64,
      tiles: Array<typeof S.red64>(tiles).fill(S.red64),
    },
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('decodeHeifWithWebCodecs', () => {
  it('reads a contiguous 48-tile grid in one payload request', async () => {
    const file = redGrid(6, 8);
    const meta = await readHeifMeta(file);
    const slice = vi.spyOn(file, 'slice');
    const fake = fakeVideoDecoder({ colors: ['R'] });
    const bitmap = await decodeHeifWithWebCodecs(file, meta, 512, { Decoder: fake.Decoder });
    bitmap.close();
    expect(slice).toHaveBeenCalledTimes(1);
    expect(fake.frames).toHaveLength(48);
    expectReleased(fake);
  });

  it('composes the tiles and applies irot then imir when the grid is transformed', async () => {
    // prd 3.2.4 (WebCodecs HEVC tiles) + prd 2.2 (HEIF transforms applied once)
    const fake = fakeVideoDecoder();

    const bitmap = await decode(quadGrid([...IROT_IMIR]), fake);

    expect([bitmap.width, bitmap.height]).toEqual([128, 128]);
    expect(quadrants(bitmap)).toEqual(['W', 'G', 'B', 'R']);
    expect(fake.frames).toHaveLength(4);
    expectReleased(fake);
    bitmap.close();
  });

  it('draws tiles at integer edges without seams when the scale is fractional', async () => {
    const fake = fakeVideoDecoder({ colors: ['R'] });

    const bitmap = await decode(redGrid(3, 3), fake, {}, 100);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    ctx?.drawImage(bitmap, 0, 0);
    const row = ctx?.getImageData(0, 50, 100, 1).data ?? new Uint8ClampedArray();
    const opaqueRed = Array.from(
      { length: 100 },
      (_, x) => row[x * 4 + 3] === 255 && (row[x * 4] ?? 0) > 200,
    );

    expect(bitmap.width).toBe(100);
    expect(opaqueRed.every(Boolean)).toBe(true);
    bitmap.close();
  });

  it('averages fine detail instead of skipping it when quality is high', async () => {
    // prd 3.11.5: 1 px white lines every 4 px, shown at 1/4 size, are an even grey, not black
    const fake = fakeVideoDecoder({
      paint: (ctx, sizePx) => {
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, sizePx, sizePx);
        ctx.fillStyle = '#fff';
        for (let x = 0; x < sizePx; x += 4) ctx.fillRect(x, 0, 1, sizePx);
      },
    });

    const bitmap = await decode(redGrid(4, 4), fake, { quality: 'high' }, 64);
    const ctx = new OffscreenCanvas(64, 64).getContext('2d');
    ctx?.drawImage(bitmap, 0, 0);
    const row = ctx?.getImageData(0, 32, 64, 1).data ?? new Uint8ClampedArray();
    const greys = Array.from({ length: 64 }, (_, x) => row[x * 4] ?? 0);

    expect([bitmap.width, bitmap.height]).toEqual([64, 64]);
    expect(Math.min(...greys)).toBeGreaterThan(58); // 255 / 4 ≈ 64
    expect(Math.max(...greys)).toBeLessThan(70);
    expectReleased(fake);
    bitmap.close();
  });

  it('fills the whole odd-sized image when quality is high and the axes round differently', async () => {
    const fake = fakeVideoDecoder({ colors: ['R'] });

    const bitmap = await decode(redGrid(3, 5), fake, { quality: 'high' }, 77); // 77 × 46.2
    const ctx = new OffscreenCanvas(77, 46).getContext('2d');
    ctx?.drawImage(bitmap, 0, 0);
    const data = ctx?.getImageData(0, 0, 77, 46).data ?? new Uint8ClampedArray();
    const opaque = Array.from({ length: 77 * 46 }, (_, i) => data[i * 4 + 3] === 255);

    expect([bitmap.width, bitmap.height]).toEqual([77, 46]);
    expect(opaque.every(Boolean)).toBe(true);
    bitmap.close();
  });

  it('keeps the orientation and size when quality is high and the scale is fractional', async () => {
    const fake = fakeVideoDecoder();

    const bitmap = await decode(quadGrid([...IROT_IMIR]), fake, { quality: 'high' }, 50);

    expect([bitmap.width, bitmap.height]).toEqual([50, 50]);
    expect(quadrants(bitmap)).toEqual(['W', 'G', 'B', 'R']);
    expectReleased(fake);
    bitmap.close();
  });

  it(`accepts a grid of exactly ${String(MAX_GRID_TILES)} tiles`, async () => {
    const fake = fakeVideoDecoder({ colors: ['R'] });

    const bitmap = await decode(redGrid(32, 32), fake, {}, 64);

    expect([bitmap.width, bitmap.height]).toEqual([64, 64]);
    expect(fake.frames).toHaveLength(MAX_GRID_TILES);
    expectReleased(fake);
    bitmap.close();
  });

  it(`rejects a grid of ${String(MAX_GRID_TILES + 1)} tiles`, async () => {
    const fake = fakeVideoDecoder();

    const error = await decode(redGrid(5, 205, 1), fake).catch((e: unknown) => e);

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
    expect((error as Error).message).toMatch(/too many tiles/);
    expect(fake.decoders).toHaveLength(0);
  });

  it('rejects tiles whose overlapping extents exceed the file size', async () => {
    // every tile claims the whole file (offset 0, length 0 = to the end)
    const fake = fakeVideoDecoder();

    const error = await decode(quadGrid([], { tileExtent: { offset: 0, length: 0 } }), fake).catch(
      (e: unknown) => e,
    );

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
    expect((error as Error).message).toMatch(/exceeds the file size/);
    expect(fake.decoders).toHaveLength(0);
  });

  it('raises E_DECODE_FAILED when the tiles do not share one hvcC', async () => {
    const fake = fakeVideoDecoder();
    const file = buildHeif({
      primary: {
        kind: 'grid',
        rows: 1,
        columns: 2,
        widthPx: 256,
        heightPx: 96,
        tiles: [S.quad128x96, S.quad192x144],
      },
    });

    const error = await decode(file, fake).catch((e: unknown) => e);

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
    expect((error as Error).message).toMatch(/differ in hvcC or size/);
    expect(fake.decoders).toHaveLength(0);
  });

  it('raises E_DECODE_FAILED when isConfigSupported rejects', async () => {
    const fake = fakeVideoDecoder({ supported: 'reject' });

    const error = await decode(quadGrid(), fake).catch((e: unknown) => e);

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
    expect(reasonOf(error)).toBe('unsupported codec');
  });
});

describe('decodeHeifWithWebCodecs — failures release frames and decoders', () => {
  it('stops waiting for dequeue when the decoder errors with a full queue', async () => {
    // T8 review M1: an errored decoder never dequeues; the wait must wake up
    const fake = fakeVideoDecoder({ mode: 'stallThenError' });

    const error = await decode(redGrid(3, 3), fake, { timeoutMs: 60_000 }).catch((e: unknown) => e);

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
    expectReleased(fake);
  });

  it('closes the frames already output when the decoder errors mid-grid', async () => {
    const fake = fakeVideoDecoder({ errorAfter: 2 });

    const error = await decode(quadGrid(), fake).catch((e: unknown) => e);

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
    expect(fake.frames).toHaveLength(2);
    expectReleased(fake);
  });

  it('closes the decoder and frames and raises E_CANCELLED when aborted mid-decode', async () => {
    // reels-conventions §3: abort → release resources → E_CANCELLED
    const fake = fakeVideoDecoder({ hangAfter: 2 });
    const controller = new AbortController();
    const slots = new Semaphore(2);

    const pending = decode(quadGrid(), fake, { signal: controller.signal, slots }).catch(
      (e: unknown) => e,
    );
    await expect.poll(() => fake.frames.length).toBe(2);
    controller.abort();

    expect(codeOf(await pending)).toBe('E_CANCELLED');
    expectReleased(fake);
    expect(slots.inUse).toBe(0);
  });

  it('closes the decoder and frames and raises E_DECODE_FAILED with reason timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fake = fakeVideoDecoder({ hangAfter: 2 });

    const pending = decode(quadGrid(), fake, { timeoutMs: 5_000 }).catch((e: unknown) => e);
    await fake.whenConfigured;
    await vi.advanceTimersByTimeAsync(5_000);
    const error = await pending;

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
    expect(reasonOf(error)).toBe('timeout');
    expectReleased(fake);
  });
});

describe('decodeHeifWithWebCodecs — HEVC decoder slots', () => {
  it('waits for a free HEVC slot when all slots are taken', async () => {
    // planning §3: ≤ 2 concurrent HEVC decoders (shared with posters)
    const fake = fakeVideoDecoder();
    const slots = new Semaphore(1);
    const release = await slots.acquire();

    const pending = decode(quadGrid(), fake, { slots });
    await expect.poll(() => slots.waiting).toBe(1);
    const decodersWhileHeld = fake.decoders.length;
    release();
    const bitmap = await pending;

    expect(decodersWhileHeld).toBe(0);
    expect(fake.decoders).toHaveLength(1);
    expect(slots.inUse).toBe(0);
    bitmap.close();
  });
});
