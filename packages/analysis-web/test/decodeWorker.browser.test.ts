/**
 * Decode worker (prd 3.25.1, acceptance 3.25.5): the real `decode.worker.ts` against the in-thread
 * decoder on JPEG / PNG / HEIC / video inputs, plus abort, dispose, crash and fallback paths over
 * an in-page MessageChannel with a scripted decoder behind the real worker API.
 */
import { AppError, isAppError, type PhotoItem } from '@trip-pack/core';
import * as Comlink from 'comlink';
import { BufferTarget, CanvasSource, Mp4OutputFormat, Output, QUALITY_LOW } from 'mediabunny';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type AnalysisDecoder, createAnalysisDecoder } from '../src/analysisDecoder';
import {
  createWorkerAnalysisDecoder,
  type DecodeWorkerEndpoint,
  type WorkerAnalysisDecoder,
  type WorkerAnalysisDecoderOptions,
} from '../src/decodeClient';
import {
  createDecodeWorkerApi,
  emptyDecodeStats,
  MAX_PENDING_PRIMARIES,
} from '../src/decodeWorkerMain';
import { photo, video } from './analyzeTripHelpers';

const decoders: AnalysisDecoder[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  decoders.splice(0).forEach((d) => d.dispose());
});

function track<T extends AnalysisDecoder>(decoder: T): T {
  decoders.push(decoder);
  return decoder;
}

function codeOf(error: unknown): string | null {
  return isAppError(error) ? error.code : null;
}

function never(): AbortSignal {
  return new AbortController().signal;
}

function canvas(widthPx: number, heightPx: number): OffscreenCanvas {
  const c = new OffscreenCanvas(widthPx, heightPx);
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  ctx.fillStyle = '#c84';
  ctx.fillRect(0, 0, widthPx, heightPx);
  ctx.fillStyle = '#26a';
  ctx.fillRect(0, 0, widthPx / 2, heightPx / 2);
  return c;
}

async function imageFile(type: 'jpeg' | 'png', w: number, h: number): Promise<File> {
  const blob = await canvas(w, h).convertToBlob({ type: `image/${type}`, quality: 0.9 });
  return new File([blob], `img.${type}`, { type: blob.type });
}

async function fixture(name: string): Promise<File> {
  const response = await fetch(new URL(`./fixtures/media/${name}`, import.meta.url));
  return new File([await response.blob()], name, { type: 'image/heic' });
}

/** 1 s H.264 clip, 64×32, 10 fps. */
async function videoFile(): Promise<File> {
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
    target: new BufferTarget(),
  });
  const c = canvas(64, 32);
  const source = new CanvasSource(c, { codec: 'avc', bitrate: QUALITY_LOW });
  output.addVideoTrack(source, { frameRate: 10 });
  await output.start();
  for (let i = 0; i < 10; i++) await source.add(i / 10, 1 / 10);
  await output.finalize();
  const buffer = output.target.buffer;
  if (!buffer) throw new Error('mux produced no buffer');
  return new File([buffer], 'clip.mp4', { type: 'video/mp4' });
}

function sizeOf(bitmap: ImageBitmap | null): [number, number] | null {
  return bitmap ? [bitmap.width, bitmap.height] : null;
}

/** Tier 1 (+ primary) summary of one decoder; every bitmap is closed. */
async function tier1Summary(decoder: AnalysisDecoder, item: PhotoItem, file: File) {
  const r = await decoder.tier1(item, file, true, never());
  const primary = r.decodePrimary ? await r.decodePrimary() : null;
  const tier2 = await decoder.tier2(item, file, never());
  const summary = {
    source: r.source,
    tier1: sizeOf(r.bitmap),
    keptTier2: sizeOf(r.tier2),
    primary: sizeOf(primary),
    tier2: sizeOf(tier2),
  };
  [r.bitmap, r.tier2, primary, tier2].forEach((b) => b?.close());
  return summary;
}

// Headless Chromium has no HEVC decoder: HEIC parity here runs the libheif path (nested in the
// decode worker); the WebCodecs HEIC path is covered by perf.spec / manual real-trip runs.
describe('createWorkerAnalysisDecoder (real worker)', () => {
  it.each([
    ['jpeg', () => imageFile('jpeg', 1600, 1200), photo({ width: 0, height: 0 })],
    ['png', () => imageFile('png', 800, 600), photo({ format: 'png', width: 0, height: 0 })],
    ['heic', () => fixture('quad64.heic'), photo({ format: 'heic', width: 0, height: 0 })],
    [
      'heic+thumb',
      () => fixture('grid-thumb.heic'),
      photo({ format: 'heic', width: 0, height: 0 }),
    ],
  ] as const)(
    'returns the same tiers and sources as the in-thread decoder for %s',
    async (_, make, item) => {
      // prd 3.25.1.2 / 3.25.5: same tiers, thumbnails, keepTier2 / decodePrimary
      const file = await make();
      const worker = track(createWorkerAnalysisDecoder({ heicNative: false }));
      const local = track(createAnalysisDecoder({ heicNative: false }));

      const viaWorker = await tier1Summary(worker, item, file);
      const inThread = await tier1Summary(local, item, file);

      expect(await worker.backend()).toBe('worker');
      expect(viaWorker).toEqual(inThread);
      expect(worker.heicPaths).toEqual(local.heicPaths); // prd 3.25.1.3
      const heicDecodes = Object.values(worker.heicPaths).reduce((a, b) => a + b, 0);
      expect(heicDecodes > 0).toBe(item.format === 'heic');
    },
  );

  it('returns the same video poster as the in-thread decoder', async () => {
    // prd 3.25.1 / 3.25.5: poster via mediabunny + WebCodecs inside the worker
    const file = await videoFile();
    const item = video({ width: 64, height: 32, durationSec: 1 });
    const worker = track(createWorkerAnalysisDecoder({ heicNative: false }));
    const local = track(createAnalysisDecoder({ heicNative: false }));

    const viaWorker = await worker.poster(item, file, never());
    const inThread = await local.poster(item, file, never());

    expect(viaWorker).not.toBeNull();
    expect(sizeOf(viaWorker)).toEqual(sizeOf(inThread));
    expect(worker.posterStats).toEqual({
      ...local.posterStats,
      maxDecodeMs: expect.any(Number) as number,
    });
    viaWorker?.close();
    inThread?.close();
  });

  it('rejects E_DECODE_FAILED for a broken file like the in-thread decoder', async () => {
    // prd 3.25.1.2: AppError codes survive the worker boundary
    const file = new File([new Uint8Array(64)], 'broken.png');
    const worker = track(createWorkerAnalysisDecoder({ heicNative: false }));

    const error = await worker
      .tier2(photo({ format: 'png' }), file, never())
      .catch((e: unknown) => e);

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
  });
});

/** Deferred result controlled by the test. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function bitmap(widthPx = 8, heightPx = 6): ImageBitmap {
  return canvas(widthPx, heightPx).transferToImageBitmap();
}

/** Scripted decoder inside the real worker API; records the signals it was given. */
function scripted(overrides: Partial<AnalysisDecoder> = {}) {
  const signals: AbortSignal[] = [];
  const decoder: AnalysisDecoder = {
    heicPaths: { native: 0, webcodecs: 0, libheif: 0 },
    tier1: (_item, _file, _keep, signal) => {
      signals.push(signal);
      return Promise.resolve({ bitmap: bitmap(), source: 'from512', tier2: null });
    },
    tier2: (_item, _file, signal) => {
      signals.push(signal);
      return Promise.resolve(bitmap(16, 12));
    },
    poster: () => Promise.resolve(null),
    clone: (b) => createImageBitmap(b),
    dispose: () => undefined,
    ...overrides,
  };
  return { decoder, signals };
}

/** The real worker API on one end of a MessageChannel; the other end acts as the worker. */
function channel(
  decoder: AnalysisDecoder,
): DecodeWorkerEndpoint & MessagePort & { terminated: boolean } {
  const { port1, port2 } = new MessageChannel();
  Comlink.expose(createDecodeWorkerApi({ createDecoder: () => decoder }), port1);
  port1.start();
  return Object.assign(port2, {
    terminated: false,
    terminate(this: { terminated: boolean }) {
      this.terminated = true;
      port1.close();
      port2.close();
    },
  });
}

function client(options: Partial<WorkerAnalysisDecoderOptions>): WorkerAnalysisDecoder {
  return track(createWorkerAnalysisDecoder({ heicNative: false, ...options }));
}

describe('createWorkerAnalysisDecoder (cancellation)', () => {
  it('rejects E_CANCELLED at once on abort and closes the bitmap that arrives later', async () => {
    // prd 3.25.1.1 + 3.25.1.4: abort → E_CANCELLED now, worker call aborted, late bitmap closed
    const late = deferred<ImageBitmap>();
    const signals: AbortSignal[] = [];
    const { decoder } = scripted({
      tier2: (_item, _file, signal) => {
        signals.push(signal);
        return late.promise;
      },
    });
    const decode = client({ createWorker: () => channel(decoder) });
    await decode.backend();
    const closed = deferred<ImageBitmap>();
    const realClose = ImageBitmap.prototype.close; // eslint-disable-line @typescript-eslint/unbound-method
    vi.spyOn(ImageBitmap.prototype, 'close').mockImplementation(function (this: ImageBitmap) {
      realClose.call(this);
      closed.resolve(this);
    });
    const controller = new AbortController();

    const pending = decode.tier2(photo(), new File([], 'a.jpg'), controller.signal);
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    controller.abort();
    const error = await pending.catch((e: unknown) => e);
    await vi.waitFor(() => expect(signals[0]?.aborted).toBe(true));
    late.resolve(bitmap());
    const released = await closed.promise;

    expect(codeOf(error)).toBe('E_CANCELLED');
    expect([released.width, released.height]).toEqual([0, 0]);
  });

  it('rejects E_CANCELLED for an already-aborted signal without reaching the worker', async () => {
    // prd 3.25.1.4
    const { decoder, signals } = scripted();
    const decode = client({ createWorker: () => channel(decoder) });
    await decode.backend();

    const error = await decode
      .tier2(photo(), new File([], 'a.jpg'), AbortSignal.abort())
      .catch((e: unknown) => e);
    const after = await decode.tier2(photo(), new File([], 'b.jpg'), never());

    expect(codeOf(error)).toBe('E_CANCELLED');
    expect(signals).toHaveLength(1); // only the second call reached the worker decoder
    after.close();
  });

  it('rejects pending calls with E_CANCELLED and terminates the worker on dispose', async () => {
    // prd 3.25.1.4
    const { decoder } = scripted({ tier2: () => new Promise<ImageBitmap>(() => undefined) });
    const endpoint = channel(decoder);
    const decode = client({ createWorker: () => endpoint });
    await decode.backend();

    const pending = decode.tier2(photo(), new File([], 'a.jpg'), never()).catch((e: unknown) => e);
    decode.dispose();

    expect(codeOf(await pending)).toBe('E_CANCELLED');
    expect(endpoint.terminated).toBe(true);
    expect(
      codeOf(await decode.tier2(photo(), new File([], 'a.jpg'), never()).catch((e: unknown) => e)),
    ).toBe('E_CANCELLED');
  });

  it('drops a pending primary when its tier-1 call is aborted', async () => {
    // prd 3.25.1.2: no pending primary outlives an aborted item
    const primary = vi.fn(() => Promise.resolve(bitmap()));
    const api = createDecodeWorkerApi({
      createDecoder: () =>
        scripted({
          tier1: () =>
            Promise.resolve({
              bitmap: bitmap(),
              source: 'heifThumb',
              tier2: null,
              decodePrimary: primary,
            }),
        }).decoder,
    });
    api.ready({ heicNative: false });

    const reply = await api.tier1(7, photo(), new File([], 'a.heic'), true);
    api.abort(7);
    const after = await api.decodePrimary(7);

    expect(reply.ok && reply.result.hasPrimary).toBe(true);
    expect(after.ok).toBe(false);
    expect(primary).not.toHaveBeenCalled();
    if (reply.ok) reply.result.bitmap.close();
  });

  it(`keeps at most ${String(MAX_PENDING_PRIMARIES)} unconsumed primaries`, async () => {
    // prd 3.25.1.2: unconsumed pending primaries are bounded (no leak)
    const api = createDecodeWorkerApi({
      createDecoder: () =>
        scripted({
          tier1: () =>
            Promise.resolve({
              bitmap: bitmap(),
              source: 'heifThumb',
              tier2: null,
              decodePrimary: () => Promise.resolve(bitmap()),
            }),
        }).decoder,
    });
    api.ready({ heicNative: false });

    for (let id = 1; id <= MAX_PENDING_PRIMARIES + 1; id++) {
      const r = await api.tier1(id, photo(), new File([], 'a.heic'), true);
      if (r.ok) r.result.bitmap.close();
    }
    const oldest = await api.decodePrimary(1);
    const newest = await api.decodePrimary(MAX_PENDING_PRIMARIES + 1);

    expect(oldest.ok).toBe(false);
    expect(newest.ok).toBe(true);
    if (newest.ok) newest.result.close();
  });
});

describe('createWorkerAnalysisDecoder (worker boundary)', () => {
  it('surfaces E_INTERNAL from the worker for a primary that is not pending', async () => {
    // prd 3.25.1.2: the worker-side "no pending primary" reply keeps its code. The client never
    // asks for it itself, so this goes through the client's Tier1Result after the worker dropped it.
    const api = createDecodeWorkerApi({
      createDecoder: () =>
        scripted({
          tier1: () =>
            Promise.resolve({
              bitmap: bitmap(),
              source: 'heifThumb',
              tier2: null,
              decodePrimary: () => Promise.resolve(bitmap()),
            }),
        }).decoder,
    });
    const { port1, port2 } = new MessageChannel();
    Comlink.expose(api, port1);
    const decode = client({
      createWorker: () => Object.assign(port2, { terminate: () => port2.close() }),
    });
    const r = await decode.tier1(photo({ format: 'heic' }), new File([], 'a.heic'), true, never());
    api.dropPrimary(1); // the first call id of a fresh client

    const error = await r.decodePrimary?.().catch((e: unknown) => e);

    expect(codeOf(error)).toBe('E_INTERNAL');
    r.bitmap.close();
  });

  it('serves decodePrimary from the worker with the tier-1 call', async () => {
    // prd 3.25.1.2: one primary decode serves both tiers
    const { decoder } = scripted({
      tier1: () =>
        Promise.resolve({
          bitmap: bitmap(),
          source: 'heifThumb',
          tier2: null,
          decodePrimary: () => Promise.resolve(bitmap(32, 24)),
        }),
    });
    const decode = client({ createWorker: () => channel(decoder) });

    const r = await decode.tier1(photo({ format: 'heic' }), new File([], 'a.heic'), true, never());
    const primary = await r.decodePrimary?.();

    expect(r.source).toBe('heifThumb');
    expect(sizeOf(primary ?? null)).toEqual([32, 24]);
    r.bitmap.close();
    primary?.close();
  });

  it('keeps the AppError code of a worker failure', async () => {
    // prd 3.25.1.2: E_OUT_OF_MEMORY stays E_OUT_OF_MEMORY
    const { decoder } = scripted({
      tier2: () => Promise.reject(new AppError('E_OUT_OF_MEMORY', 'oom')),
    });
    const decode = client({ createWorker: () => channel(decoder) });

    const error = await decode
      .tier2(photo(), new File([], 'a.jpg'), never())
      .catch((e: unknown) => e);

    expect(codeOf(error)).toBe('E_OUT_OF_MEMORY');
  });

  it('updates the stats objects in place from every reply', async () => {
    // prd 3.25.1.3: stats readable synchronously on the main thread, same objects
    const heicPaths = { native: 0, webcodecs: 0, libheif: 0 };
    const { decoder } = scripted({
      heicPaths,
      tier2: () => {
        heicPaths.webcodecs++;
        return Promise.resolve(bitmap());
      },
    });
    const decode = client({ createWorker: () => channel(decoder) });
    const view = decode.heicPaths;

    (await decode.tier2(photo(), new File([], 'a.heic'), never())).close();

    expect(view).toBe(decode.heicPaths);
    expect(view).toEqual({ native: 0, webcodecs: 1, libheif: 0 });
  });

  it('forwards finished() to the worker decoder', async () => {
    // prd 3.25.1.3
    const finished = vi.fn();
    const { decoder } = scripted({ finished });
    const decode = client({ createWorker: () => channel(decoder) });
    await decode.backend();

    decode.finished(true, 12);

    await vi.waitFor(() => expect(finished).toHaveBeenCalledWith(true, 12));
  });

  it('rejects in-flight calls E_DECODE_FAILED on a crash and starts a fresh worker next', async () => {
    // prd 3.25.1.5: crash after startup is a per-file failure; the run continues
    const endpoints: Array<ReturnType<typeof channel>> = [];
    const first = scripted({ tier2: () => new Promise<ImageBitmap>(() => undefined) }).decoder;
    const decode = client({
      createWorker: () => {
        const endpoint = channel(endpoints.length === 0 ? first : scripted().decoder);
        endpoints.push(endpoint);
        return endpoint;
      },
    });
    await decode.backend();

    const pending = decode.tier2(photo(), new File([], 'a.jpg'), never()).catch((e: unknown) => e);
    endpoints[0]?.dispatchEvent(new Event('error'));
    const error = await pending;
    const next = await decode.tier2(photo(), new File([], 'b.jpg'), never());

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
    expect(endpoints).toHaveLength(2);
    expect(endpoints[0]?.terminated).toBe(true);
    expect(await decode.backend()).toBe('worker');
    next.close();
  });
});

describe('createWorkerAnalysisDecoder (backend kind and final stats)', () => {
  it('reports none before the first call', () => {
    // prd 3.25.1.5: nothing decoded → no decode line in the performance report
    const decode = client({ createWorker: () => channel(scripted().decoder) });

    expect(decode.backendKind()).toBe('none');
  });

  it('reports worker once the worker served a call', async () => {
    // prd 3.25.1.5: the performance report names the decode backend
    const decode = client({ createWorker: () => channel(scripted().decoder) });

    (await decode.tier2(photo(), new File([], 'a.jpg'), never())).close();

    expect(decode.backendKind()).toBe('worker');
  });

  it('reports thread after the fallback', async () => {
    // prd 3.25.1.5
    const decode = client({
      createWorker: () => {
        throw new Error('no module workers');
      },
      createFallback: () => scripted().decoder,
    });

    (await decode.tier2(photo(), new File([], 'a.jpg'), never())).close();

    expect(decode.backendKind()).toBe('thread');
  });

  it('drops the pending primary when the tier-1 signal aborts while the worker answers', async () => {
    // prd 3.25.1.2: an aborted item leaves no pending primary in the worker
    const controller = new AbortController();
    const { decoder } = scripted({
      tier1: () => {
        controller.abort(); // the item is cancelled while its tier 1 is in flight
        return Promise.resolve({
          bitmap: bitmap(),
          source: 'heifThumb',
          tier2: null,
          decodePrimary: () => Promise.resolve(bitmap()),
        });
      },
    });
    const api = createDecodeWorkerApi({ createDecoder: () => decoder });
    const dropPrimary = vi.spyOn(api, 'dropPrimary');
    const { port1, port2 } = new MessageChannel();
    Comlink.expose(api, port1);
    const endpoint = Object.assign(port2, { terminate: () => port2.close() });
    const decode = client({ createWorker: () => endpoint });

    const error = await decode
      .tier1(photo({ format: 'heic' }), new File([], 'a.heic'), true, controller.signal)
      .catch((e: unknown) => e);

    expect(codeOf(error)).toBe('E_CANCELLED');
    await vi.waitFor(() => expect(dropPrimary).toHaveBeenCalled());
  });

  it('flush() waits for the stats of the last finished() call', async () => {
    // prd 3.25.1.3: the final runtime snapshot includes the last completion
    const concurrency = { ...emptyDecodeStats().concurrency, initial: 2, current: 2 };
    const { decoder } = scripted({
      concurrency,
      finished: () => {
        concurrency.current = 1;
      },
    });
    const decode = client({ createWorker: () => channel(decoder) });
    await decode.backend();

    decode.finished(false, 3);
    await decode.flush();

    expect(decode.concurrency.current).toBe(1);
  });

  it('flush() resolves when the worker is gone', async () => {
    // prd 3.25.1.3 + 3.25.1.5: the final stats wait never hangs after a crash
    const endpoint = channel(scripted({ finished: () => undefined }).decoder);
    const decode = client({ createWorker: () => endpoint });
    await decode.backend();
    endpoint.terminate(); // replies never arrive

    decode.finished(false, 3);
    endpoint.dispatchEvent(new Event('error'));

    await expect(decode.flush()).resolves.toBeUndefined();
  });
});

describe('createWorkerAnalysisDecoder (fallback)', () => {
  it('uses the in-thread decoder when worker creation throws', async () => {
    // prd 3.25.1.5 / 3.25.5
    const fallback = scripted();
    const decode = client({
      createWorker: () => {
        throw new Error('SecurityError');
      },
      createFallback: () => fallback.decoder,
    });

    const bitmapOut = await decode.tier2(photo(), new File([], 'a.jpg'), never());

    expect(await decode.backend()).toBe('thread');
    expect(fallback.signals).toHaveLength(1);
    bitmapOut.close();
  });

  it('decodes a real PNG in-thread when worker creation throws', async () => {
    // prd 3.25.1.5: no user-visible error, today's decoder
    const decode = client({
      createWorker: () => {
        throw new Error('no module workers');
      },
    });
    const file = await imageFile('png', 800, 600);

    const r = await decode.tier1(
      photo({ format: 'png', width: 0, height: 0 }),
      file,
      false,
      never(),
    );

    expect([r.source, r.bitmap.width, r.bitmap.height]).toEqual(['from512', 256, 192]);
    r.bitmap.close();
  });

  it('uses the in-thread decoder when the worker crashes during startup', async () => {
    // prd 3.25.1.5
    const { port2 } = new MessageChannel(); // nothing answers ready()
    const endpoint = Object.assign(port2, { terminate: vi.fn() });
    const decode = client({
      createWorker: () => endpoint,
      createFallback: () => scripted().decoder,
    });

    const backend = decode.backend();
    endpoint.dispatchEvent(new Event('error'));

    expect(await backend).toBe('thread');
    expect(endpoint.terminate).toHaveBeenCalled();
  });

  it('uses the in-thread decoder when the worker does not answer ready() in time', async () => {
    // prd 3.25.1.5 (planning: ready ping with a timeout)
    const { port2 } = new MessageChannel();
    const endpoint = Object.assign(port2, { terminate: vi.fn() });
    const decode = client({
      createWorker: () => endpoint,
      createFallback: () => scripted().decoder,
      readyTimeoutMs: 1,
    });

    expect(await decode.backend()).toBe('thread');
  });
});
