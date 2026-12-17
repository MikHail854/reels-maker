import { AppError, serializeAppError } from '@trip-pack/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LIBHEIF_RECYCLE_AFTER } from '../src/decodeConstants';
import { createHeicDecoder, type HeicDecoder, probeHeicWebCodecs } from '../src/heic';
import { readHeifMeta } from '../src/heifMeta';
import { RASTER_DECODE_TIMEOUT_MS } from '../src/decodeConstants';
import { heicSampleBlob } from '../src/heicSample';
import { type HeicWorkerRequest, isHeicWorkerRequest } from '../src/heicProtocol';
import { installHeicWorker } from '../src/heicWorkerMain';
import { type BytesHolder, decodeWithLibheif, type LibHeif, loadLibheif } from '../src/libheif';
import { LibheifPool, type LibheifPoolOptions } from '../src/libheifPool';
import {
  FakeWorker,
  type FakeWorkerOptions,
  type FakeWorkerReply,
  fakeVideoDecoder,
  tinyBitmap,
} from './fixtures/fakes';
import { buildHeif, HEVC_STREAMS, quadGrid, type TransformSpec } from './fixtures/heif';
import { quadrants } from './fixtures/pixels';

const S = HEVC_STREAMS;
/** Quad grid with irot 90 then imir axis 1 → upright quadrants (measured with libheif). */
const IROT_IMIR = [
  { type: 'irot', ccwDeg: 90 },
  { type: 'imir', axis: 1 },
] as const;
const IROT_IMIR_QUADRANTS = ['W', 'G', 'B', 'R'];

function codeOf(e: unknown): string | null {
  return e instanceof AppError ? e.code : null;
}

function reasonOf(e: unknown): unknown {
  return e instanceof AppError ? e.details?.reason : undefined;
}

let services: HeicDecoder[] = [];
function service(options: Parameters<typeof createHeicDecoder>[0]): HeicDecoder {
  const s = createHeicDecoder(options);
  services.push(s);
  return s;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  services.forEach((s) => s.dispose());
  services = [];
});

/** 4×3 grid of 64 px tiles (256×192) + an optional thumbnail item. */
function gridWithThumb(
  thumbnail: (typeof S)[keyof typeof S] | undefined,
  thumbnailTransforms: TransformSpec[] = [],
): Blob {
  const tiles = Array.from(
    { length: 12 },
    (_, i) => [S.red64, S.green64, S.blue64][i % 3] ?? S.red64,
  );
  return buildHeif({
    primary: { kind: 'grid', rows: 3, columns: 4, widthPx: 256, heightPx: 192, tiles },
    ...(thumbnail ? { thumbnail, thumbnailTransforms } : {}),
  });
}

describe('HeicDecoder (libheif worker, real)', () => {
  it('decodes an irot+imir grid upright when the browser has no native HEIC', async () => {
    // prd 3.2.4: libheif wasm in a worker; transforms from the HEIF boxes only (prd 2.2)
    const heic = service({ heicNative: false, webCodecs: false });

    const { bitmap, path } = await heic.decode(quadGrid([...IROT_IMIR]), 512);

    expect(path).toBe('libheif');
    expect([bitmap.width, bitmap.height]).toEqual([128, 128]);
    expect(quadrants(bitmap)).toEqual(IROT_IMIR_QUADRANTS);
    bitmap.close();
  });

  it('downscales to the requested long side when the image is larger', async () => {
    const heic = service({ heicNative: false, webCodecs: false });

    const { bitmap } = await heic.decode(gridWithThumb(undefined), 64);

    expect([bitmap.width, bitmap.height]).toEqual([64, 48]);
    bitmap.close();
  });

  it('decodes the thumbnail item when it is at least 160 px', async () => {
    // prd 3.2.1: HEIC thumbnail ≥ 160 px → tier 1
    const heic = service({ heicNative: false, webCodecs: false });

    const thumb = await heic.decodeThumbnail(gridWithThumb(S.quad192x144), 256);

    expect(thumb && [thumb.width, thumb.height]).toEqual([192, 144]);
    expect(thumb && quadrants(thumb)).toEqual(['R', 'G', 'B', 'W']);
    thumb?.close();
  });

  it('returns no thumbnail when the thumbnail item is below 160 px', async () => {
    const heic = service({ heicNative: false, webCodecs: false });

    expect(await heic.decodeThumbnail(gridWithThumb(S.quad128x96), 256)).toBeNull();
  });

  it('raises E_DECODE_FAILED when the coded data is garbage', async () => {
    // prd 3.2.4: decode failure → decode_failed, run continues
    const garbage = { ...S.quad64, data: btoa('x'.repeat(40)) };
    const heic = service({ heicNative: false, webCodecs: false });

    const error = await heic
      .decode(buildHeif({ primary: { kind: 'item', stream: garbage } }), 512)
      .catch((e: unknown) => e);

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
  });

  it('raises E_DECODE_FAILED with "Not a HEIF image" when an AVIF is named .heic', async () => {
    const avif = buildHeif({
      primary: { kind: 'item', stream: S.quad64 },
      brands: ['avif', 'mif1', 'miaf'],
    });
    const heic = service({ heicNative: false, webCodecs: false });

    const error = await heic.decode(avif, 512).catch((e: unknown) => e);

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
    expect((error as Error).message).toBe('Not a HEIF image');
  });

  it('raises E_CANCELLED when the signal is already aborted', async () => {
    const heic = service({ heicNative: false, webCodecs: false });

    const error = await heic
      .decode(quadGrid(), 512, { signal: AbortSignal.abort() })
      .catch((e: unknown) => e);

    expect(codeOf(error)).toBe('E_CANCELLED');
  });
});

describe('HeicDecoder native path', () => {
  it('uses createImageBitmap with the upright target size when HEIC is native', async () => {
    // prd 3.2.4: native decode where createImageBitmap supports it
    const calls: Array<ImageBitmapOptions | undefined> = [];
    const heic = service({
      heicNative: true,
      createImageBitmap: async (_image, options) => {
        calls.push(options);
        return tinyBitmap();
      },
    });

    const { bitmap, path } = await heic.decode(quadGrid([{ type: 'irot', ccwDeg: 90 }]), 64);

    expect(path).toBe('native');
    expect(calls[0]).toMatchObject({
      resizeWidth: 64,
      resizeHeight: 64,
      imageOrientation: 'from-image',
    });
    bitmap.close();
  });

  it('asks the browser for its best resize only when quality is high', async () => {
    // prd 3.11.5 (viewer); the default stays as the analysis metrics were tuned
    const resizes: Array<ResizeQuality | undefined> = [];
    const heic = service({
      heicNative: true,
      createImageBitmap: async (_image, options) => {
        resizes.push(options?.resizeQuality);
        return tinyBitmap();
      },
    });

    (await heic.decode(quadGrid(), 64)).bitmap.close();
    (await heic.decode(quadGrid(), 64, { quality: 'high' })).bitmap.close();

    expect(resizes).toEqual(['medium', 'high']);
  });

  it('falls back to libheif when the native decode throws', async () => {
    const heic = service({
      heicNative: true,
      createImageBitmap: () => Promise.reject(new DOMException('no', 'InvalidStateError')),
    });

    const { bitmap, path } = await heic.decode(quadGrid(), 512);

    expect(path).toBe('libheif');
    expect(quadrants(bitmap)).toEqual(['R', 'G', 'B', 'W']);
    bitmap.close();
  });
});

describe('HeicDecoder WebCodecs path', () => {
  it('uses WebCodecs when the probe passes', async () => {
    const fake = fakeVideoDecoder();
    const heic = service({ heicNative: false, Decoder: fake.Decoder });

    const { bitmap, path } = await heic.decode(quadGrid([...IROT_IMIR]), 512);

    expect(path).toBe('webcodecs');
    expect(quadrants(bitmap)).toEqual(IROT_IMIR_QUADRANTS);
    bitmap.close();
  });

  it('falls back to libheif when the WebCodecs path throws', async () => {
    const fake = fakeVideoDecoder({ mode: 'error' });
    const heic = service({ heicNative: false, webCodecs: true, Decoder: fake.Decoder });

    const { bitmap, path } = await heic.decode(quadGrid([...IROT_IMIR]), 512);

    expect(path).toBe('libheif');
    expect(quadrants(bitmap)).toEqual(IROT_IMIR_QUADRANTS);
    bitmap.close();
  });
});

describe('probeHeicWebCodecs', () => {
  it('passes with a working HEVC decoder', async () => {
    expect(await probeHeicWebCodecs({ Decoder: fakeVideoDecoder().Decoder })).toBe(true);
  });

  it('fails when the decoder outputs the wrong picture', async () => {
    expect(await probeHeicWebCodecs({ Decoder: fakeVideoDecoder({ colors: ['B'] }).Decoder })).toBe(
      false,
    );
  });

  it('matches the browser HEVC support of this machine', async () => {
    // Headless Chromium has no HEVC (T2) → false; a browser with HEVC decodes the real sample.
    const meta = await readHeifMeta(heicSampleBlob());
    const config = { codec: 'hvc1.1.6.L93.B0', codedWidth: 64, codedHeight: 64 };
    const support = await VideoDecoder.isConfigSupported(config).catch(() => ({
      supported: false,
    }));

    const probed = await probeHeicWebCodecs();

    expect(meta.primaryId).toBe(1);
    if (support.supported !== true) expect(probed).toBe(false);
  });
});

/** A pool over {@link FakeWorker}s that all answer with `reply`; `workers` lists every spawn. */
function fakePool(
  reply: (req: HeicWorkerRequest) => FakeWorkerReply | Promise<FakeWorkerReply>,
  options: Omit<LibheifPoolOptions, 'createWorker'> = {},
  workerOptions: FakeWorkerOptions = {},
): { pool: LibheifPool; workers: FakeWorker[] } {
  const workers: FakeWorker[] = [];
  const pool = new LibheifPool({
    ...options,
    createWorker: () => {
      const w = new FakeWorker(reply, workerOptions);
      workers.push(w);
      return w as unknown as Worker;
    },
  });
  pools.push(pool);
  return { pool, workers };
}

let pools: LibheifPool[] = [];
afterEach(() => {
  pools.forEach((p) => p.dispose());
  pools = [];
});

/** A reply the test releases later; `bitmaps` are the bitmaps it delivered. */
function heldReply(): {
  reply: () => Promise<FakeWorkerReply>;
  release: () => void;
  bitmaps: ImageBitmap[];
} {
  let open: () => void = () => undefined;
  const gate = new Promise<void>((r) => {
    open = r;
  });
  const bitmaps: ImageBitmap[] = [];
  return {
    reply: async () => {
      await gate;
      const bitmap = await tinyBitmap();
      bitmaps.push(bitmap);
      return { bitmap };
    },
    release: () => open(),
    bitmaps,
  };
}

const decodeAny = (pool: LibheifPool, signal?: AbortSignal): Promise<unknown> =>
  pool.decode(new Blob(), null, 64, signal).catch((e: unknown) => e);

describe('LibheifPool — worker lifecycle', () => {
  it('recycles a worker after N decodes', async () => {
    // planning §3: wasm heap never shrinks → recycle the worker
    const { pool, workers } = fakePool(async () => ({ bitmap: await tinyBitmap() }), {
      maxWorkers: 1,
      recycleAfter: 2,
    });

    for (let i = 0; i < 3; i++) (await pool.decode(new Blob(), null, 64)).close();

    expect(workers).toHaveLength(2);
    expect(workers[0]?.terminated).toBe(true);
    expect(workers[1]?.terminated).toBe(false);
  });

  it(`recycles after ${String(LIBHEIF_RECYCLE_AFTER)} decodes by default`, async () => {
    const { pool, workers } = fakePool(async () => ({ bitmap: await tinyBitmap() }), {
      maxWorkers: 1,
    });

    for (let i = 0; i < LIBHEIF_RECYCLE_AFTER; i++)
      (await pool.decode(new Blob(), null, 64)).close();
    const terminatedAfterLimit = workers[0]?.terminated;
    (await pool.decode(new Blob(), null, 64)).close();

    expect(terminatedAfterLimit).toBe(true);
    expect(workers.map((w) => w.requests.length)).toEqual([LIBHEIF_RECYCLE_AFTER, 1]);
  });

  it('never runs more than 2 workers when more are requested', async () => {
    // planning §3: ≤ 2 libheif workers
    const { pool, workers } = fakePool(async () => ({ bitmap: await tinyBitmap() }), {
      maxWorkers: 8,
    });

    const results = await Promise.all(
      Array.from({ length: 5 }, () => pool.decode(new Blob(), null, 64)),
    );
    results.forEach((b) => b.close());

    expect(workers).toHaveLength(2);
    expect(workers.map((w) => w.requests.length).sort()).toEqual([2, 3]);
  });

  it('replaces the worker after a failed response', async () => {
    // T8 review H3: libheif state after an error is not trusted
    const failure = serializeAppError(new AppError('E_DECODE_FAILED', 'bad file'));
    let calls = 0;
    const { pool, workers } = fakePool(
      async () => (++calls === 1 ? { error: failure } : { bitmap: await tinyBitmap() }),
      { maxWorkers: 1 },
    );

    const error = await decodeAny(pool);
    const next = await pool.decode(new Blob(), null, 64);

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
    expect(workers).toHaveLength(2);
    expect(workers[0]?.terminated).toBe(true);
    next.close();
  });

  it('passes the worker error code through', async () => {
    const oom = serializeAppError(new AppError('E_OUT_OF_MEMORY', 'libheif ran out of memory'));
    const { pool } = fakePool(() => ({ error: oom }));

    expect(codeOf(await decodeAny(pool))).toBe('E_OUT_OF_MEMORY');
  });
});

describe('LibheifPool — failures', () => {
  it('raises E_DECODE_FAILED and replaces the worker when it crashes', async () => {
    let crash = true;
    const { pool, workers } = fakePool(
      async () => (crash ? 'crash' : { bitmap: await tinyBitmap() }),
      { maxWorkers: 1 },
    );

    const error = await decodeAny(pool);
    crash = false;
    const next = await pool.decode(new Blob(), null, 64);

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
    expect(reasonOf(error)).toBe('worker crashed');
    expect(workers).toHaveLength(2);
    next.close();
  });

  it('raises E_DECODE_FAILED and replaces the worker on messageerror', async () => {
    const { pool, workers } = fakePool(() => 'messageerror', { maxWorkers: 1 });

    const error = await decodeAny(pool);

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
    expect((error as Error).message).toMatch(/could not be decoded/);
    expect(workers[0]?.terminated).toBe(true);
  });

  it('raises E_DECODE_FAILED with reason timeout and terminates the worker', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { pool, workers } = fakePool(() => 'never', { timeoutMs: 5_000 });

    const pending = decodeAny(pool);
    await vi.advanceTimersByTimeAsync(5_000);
    const error = await pending;

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
    expect(reasonOf(error)).toBe('timeout');
    expect(workers[0]?.terminated).toBe(true);
  });

  it('raises E_INTERNAL for every job when the worker cannot start', async () => {
    const pool = new LibheifPool({
      maxWorkers: 1,
      createWorker: () => {
        throw new DOMException('blocked', 'SecurityError');
      },
    });
    pools.push(pool);

    const results = await Promise.all([decodeAny(pool), decodeAny(pool)]);

    expect(results.map(codeOf)).toEqual(['E_INTERNAL', 'E_INTERNAL']);
  });

  it('raises E_INTERNAL and drops the worker when postMessage throws', async () => {
    const { pool, workers } = fakePool(() => 'never', { maxWorkers: 1 }, { postThrows: true });

    const error = await decodeAny(pool);

    expect(codeOf(error)).toBe('E_INTERNAL');
    expect(workers[0]?.terminated).toBe(true);
    expect(pool.workerCount).toBe(0);
  });
});

describe('LibheifPool — cancellation', () => {
  it('terminates the worker and raises E_CANCELLED when a running decode is aborted', async () => {
    // prd 3.13: on cancel terminate workers
    const { pool, workers } = fakePool(() => 'never');
    const controller = new AbortController();

    const pending = decodeAny(pool, controller.signal);
    await expect.poll(() => workers[0]?.requests.length).toBe(1);
    controller.abort();

    expect(codeOf(await pending)).toBe('E_CANCELLED');
    expect(workers[0]?.terminated).toBe(true);
  });

  it('removes an aborted queued decode without terminating the running worker', async () => {
    const { pool, workers } = fakePool(() => 'never', { maxWorkers: 1 });
    const controller = new AbortController();

    const running = decodeAny(pool);
    const queued = decodeAny(pool, controller.signal);
    controller.abort();

    expect(codeOf(await queued)).toBe('E_CANCELLED');
    expect(workers).toHaveLength(1);
    expect(workers[0]?.terminated).toBe(false);
    expect(workers[0]?.requests).toHaveLength(1);
    pool.dispose();
    expect(codeOf(await running)).toBe('E_CANCELLED');
  });

  it('rejects queued decodes with E_CANCELLED when disposed', async () => {
    const { pool } = fakePool(() => 'never', { maxWorkers: 1 });

    const a = decodeAny(pool);
    const b = decodeAny(pool);
    pool.dispose();

    expect([codeOf(await a), codeOf(await b)]).toEqual(['E_CANCELLED', 'E_CANCELLED']);
  });
});

describe('LibheifPool — late replies', () => {
  it('closes the bitmap of a reply that arrives after the timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const held = heldReply();
    const { pool } = fakePool(held.reply, { timeoutMs: 5_000 }, { deliverAfterTerminate: true });

    const pending = decodeAny(pool);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(reasonOf(await pending)).toBe('timeout');
    held.release();

    await expect.poll(() => held.bitmaps.length).toBe(1);
    await expect.poll(() => held.bitmaps[0]?.width).toBe(0);
  });

  it('closes the bitmap of a reply that arrives after the abort', async () => {
    const held = heldReply();
    const { pool, workers } = fakePool(held.reply, {}, { deliverAfterTerminate: true });
    const controller = new AbortController();

    const pending = decodeAny(pool, controller.signal);
    await expect.poll(() => workers[0]?.requests.length).toBe(1);
    controller.abort();
    expect(codeOf(await pending)).toBe('E_CANCELLED');
    held.release();

    await expect.poll(() => held.bitmaps.length).toBe(1);
    await expect.poll(() => held.bitmaps[0]?.width).toBe(0);
  });
});

type FakeImage = {
  get_width(): number;
  get_height(): number;
  is_primary(): boolean;
  display(target: unknown, cb: (r: unknown) => void): void;
  free(): void;
};

function fakeImage(widthPx: number, heightPx: number, log: string[] = []): FakeImage {
  return {
    get_width: () => widthPx,
    get_height: () => heightPx,
    is_primary: () => true,
    display: (target, cb) => {
      log.push('display');
      cb(target);
    },
    free: () => log.push('free'),
  };
}

function fakeLib(decode: (bytes: Uint8Array) => unknown[], log: string[] = []): LibHeif {
  return {
    HeifDecoder: class {
      decoder = {};
      decode = decode;
    } as unknown as LibHeif['HeifDecoder'],
    HeifImage: class {} as unknown as LibHeif['HeifImage'],
    heif_context_free: () => log.push('context_free'),
    heif_js_context_get_image_handle: () => null,
  };
}

const TARGET = { itemId: null, longSidePx: 64 };

describe('native HEIC decode', () => {
  it('gives up on a decoder that never answers and falls back to libheif', async () => {
    // prd 3.26.3
    const pool = vi.spyOn(LibheifPool.prototype, 'decode').mockResolvedValue(await tinyBitmap());
    const create = vi.fn(() => new Promise<ImageBitmap>(() => undefined));
    const decoder = service({ heicNative: true, createImageBitmap: create });
    const file = heicSampleBlob();
    vi.useFakeTimers();

    const result = decoder.decode(file, 64);
    await vi.waitFor(() => expect(create).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(RASTER_DECODE_TIMEOUT_MS);

    expect((await result).path).toBe('libheif');
    expect(pool).toHaveBeenCalledTimes(1);
    (await result).bitmap.close();
  });
});

describe('decodeWithLibheif', () => {
  it('reports a wasm allocation failure as a per-item E_DECODE_FAILED with reason out_of_memory', async () => {
    // prd §4 (T8 review decision): OOM inside the isolated HEIC worker → item decode_failed
    const lib = fakeLib(() => {
      throw new RangeError('WebAssembly.Memory.grow(): Maximum memory size exceeded');
    });

    const error = await decodeWithLibheif(lib, { bytes: new Uint8Array(4) }, TARGET).catch(
      (e: unknown) => e,
    );

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
    expect((error as AppError).details?.reason).toBe('out_of_memory');
  });

  it('rejects an image over the pixel limit as E_DECODE_FAILED before allocating', async () => {
    // prd 3.26.1: the bitstream may be larger than the header checked at ingest
    const lib = fakeLib(() => [fakeImage(1_000_000, 1_000_000)]);

    const error = await decodeWithLibheif(lib, { bytes: new Uint8Array(4) }, TARGET).catch(
      (e: unknown) => e,
    );

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
    expect((error as AppError).details?.reason).toBe('too_many_pixels');
  });

  it('raises E_DECODE_FAILED when display throws synchronously', async () => {
    const image = {
      ...fakeImage(4, 4),
      display: () => {
        throw new Error('boom');
      },
    };

    const error = await decodeWithLibheif(
      fakeLib(() => [image]),
      { bytes: new Uint8Array(4) },
      TARGET,
    ).catch((e: unknown) => e);

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
  });

  it('raises E_DECODE_FAILED when libheif finds no image', async () => {
    const error = await decodeWithLibheif(
      fakeLib(() => []),
      { bytes: new Uint8Array(4) },
      TARGET,
    ).catch((e: unknown) => e);

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
  });

  it('drops the file bytes and frees libheif handles before creating the bitmap', async () => {
    // T2 memory: never hold file bytes + wasm copy + RGBA + bitmap at once
    const log: string[] = [];
    const holder: BytesHolder = { bytes: new Uint8Array(4) };
    let bytesDuringDecode: Uint8Array | null = null;
    const lib = fakeLib((bytes) => {
      bytesDuringDecode = bytes;
      return [fakeImage(8, 8, log)];
    }, log);
    const realCreate = globalThis.createImageBitmap.bind(globalThis) as (
      ...args: unknown[]
    ) => Promise<ImageBitmap>;
    vi.spyOn(globalThis, 'createImageBitmap').mockImplementation((...args: unknown[]) => {
      log.push(`createImageBitmap(holder=${holder.bytes === null ? 'empty' : 'full'})`);
      return realCreate(...args);
    });

    const bitmap = await decodeWithLibheif(lib, holder, TARGET);

    expect(bytesDuringDecode).not.toBeNull();
    expect(log).toEqual(['display', 'free', 'context_free', 'createImageBitmap(holder=empty)']);
    bitmap.close();
  });

  it('empties the holder when decoding a real file', async () => {
    const holder: BytesHolder = { bytes: new Uint8Array(await heicSampleBlob().arrayBuffer()) };

    const bitmap = await decodeWithLibheif(await loadLibheif(), holder, TARGET);

    expect(holder.bytes).toBeNull();
    expect([bitmap.width, bitmap.height]).toEqual([64, 64]);
    bitmap.close();
  });
});

describe('isHeicWorkerRequest', () => {
  it('rejects a non-finite long side', () => {
    const base = { type: 'decode', id: 1, file: new Blob(), itemId: null };

    expect(isHeicWorkerRequest({ ...base, longSidePx: 64 })).toBe(true);
    expect(isHeicWorkerRequest({ ...base, longSidePx: Infinity })).toBe(false);
  });
});

describe('installHeicWorker', () => {
  type Posted = {
    message: { type: string; id: number; error?: { code: string } };
    transfer: unknown;
  };

  function fakeScope(postThrowsFor?: string): EventTarget & {
    posted: Posted[];
    postMessage(m: Posted['message'], o?: { transfer?: unknown }): void;
  } {
    const target = new EventTarget() as EventTarget & {
      posted: Posted[];
      postMessage(m: Posted['message'], o?: { transfer?: unknown }): void;
    };
    target.posted = [];
    target.postMessage = (message, options) => {
      if (message.type === postThrowsFor) throw new DOMException('no', 'DataCloneError');
      target.posted.push({ message, transfer: options?.transfer });
    };
    return target;
  }

  const request = (id: number) =>
    new MessageEvent('message', {
      data: {
        type: 'decode',
        id,
        file: new Blob([new Uint8Array(4)]),
        itemId: null,
        longSidePx: 64,
      },
    });

  it('fails the in-flight request at once when libheif rejects asynchronously', async () => {
    // T8 review H3: an async throw inside display() must not wait for the pool timeout
    const scope = fakeScope();
    let started = false;
    installHeicWorker(scope, () => {
      started = true;
      return new Promise(() => undefined); // display() callback never comes
    });

    scope.dispatchEvent(request(7));
    await expect.poll(() => started).toBe(true);
    const rejected = Promise.reject(new Error('libheif internal'));
    rejected.catch(() => undefined);
    scope.dispatchEvent(
      new PromiseRejectionEvent('unhandledrejection', {
        promise: rejected,
        reason: new Error('x'),
      }),
    );

    expect(scope.posted.map((p) => [p.message.type, p.message.id, p.message.error?.code])).toEqual([
      ['failed', 7, 'E_DECODE_FAILED'],
    ]);
  });

  it('transfers the decoded bitmap', async () => {
    const scope = fakeScope();
    installHeicWorker(scope, () => tinyBitmap());

    scope.dispatchEvent(request(1));
    await expect.poll(() => scope.posted.length).toBe(1);

    expect(scope.posted[0]?.message.type).toBe('decoded');
    expect(scope.posted[0]?.transfer).toHaveLength(1);
  });

  it('closes the bitmap and reports failure when posting the result throws', async () => {
    const scope = fakeScope('decoded');
    let bitmap: ImageBitmap | null = null;
    installHeicWorker(scope, async () => {
      bitmap = await tinyBitmap();
      return bitmap;
    });

    scope.dispatchEvent(request(3));
    await expect.poll(() => scope.posted.length).toBe(1);

    expect(scope.posted[0]?.message.type).toBe('failed');
    expect((bitmap as ImageBitmap | null)?.width).toBe(0);
  });
});
