import { IDENTITY_COLOR, LUT_IDS, type LutId } from '@trip-pack/core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { LutUrls } from '../src/protocol';
import { type RendererWorkerClient, createRendererWorkerClient } from '../src/rendererClient';
import { SlideRenderer } from '../src/renderSlide';
import {
  EXPORT_MIN_SIZE,
  countingLutLoader,
  expectRgbClose,
  flatBitmap,
  makeSlide,
  pixelAt,
  readBlobPixels,
  readLutText,
  readPixels,
  rejection,
  testCardBitmap,
} from './helpers';

const SIZE = { widthPx: 108, heightPx: 135 };
let lutUrls: LutUrls;
let clients: RendererWorkerClient[] = [];

beforeAll(async () => {
  const entries = await Promise.all(
    LUT_IDS.map(async (id): Promise<[LutId, string]> => [
      id,
      URL.createObjectURL(new Blob([await readLutText(id)], { type: 'text/plain' })),
    ]),
  );
  lutUrls = Object.fromEntries(entries) as LutUrls;
});

afterAll(() => Object.values(lutUrls).forEach((url) => URL.revokeObjectURL(url)));

afterEach(() => {
  clients.forEach((c) => c.dispose());
  clients = [];
  vi.restoreAllMocks();
});

function newClient(worker?: Worker): RendererWorkerClient {
  const client = createRendererWorkerClient(
    worker === undefined ? { lutUrls } : { lutUrls, worker },
  );
  clients.push(client);
  return client;
}

/** In-page stand-in for the worker: records posted messages, can fail `postMessage`. */
class FakeWorker extends EventTarget {
  readonly posted: unknown[] = [];
  terminated = false;
  failRender = false;

  postMessage(message: unknown): void {
    const type = (message as { readonly type?: unknown }).type;
    if (this.failRender && type === 'render') {
      throw new DOMException('An ImageBitmap is detached', 'DataCloneError');
    }
    this.posted.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  asWorker(): Worker {
    return this as unknown as Worker;
  }
}

function newWorker(): Worker {
  return new Worker(new URL('../src/renderer.worker.ts', import.meta.url), { type: 'module' });
}

/** Collects the worker replies addressed to `id`. */
function replyFor(worker: Worker, id: number): Promise<unknown> {
  return new Promise((resolve) => {
    const onMessage = (event: MessageEvent<unknown>): void => {
      if ((event.data as { readonly id?: unknown }).id !== id) return;
      worker.removeEventListener('message', onMessage);
      resolve(event.data);
    };
    worker.addEventListener('message', onMessage);
  });
}

describe('createRendererWorkerClient', () => {
  it('renders in the worker the same pixels as the in-thread renderer when given the same slide', async () => {
    const client = newClient();
    const local = new SlideRenderer({ loadLut: countingLutLoader().load });
    const slide = makeSlide('fit', undefined, { ...IDENTITY_COLOR, wbGain: [1.05, 1, 0.95] });

    const remote = await client.renderToBitmap({
      slide,
      bitmap: await testCardBitmap(600, 300),
      look: 'warm',
      size: SIZE,
    });
    const reference = await local.renderToBitmap({
      slide,
      bitmap: await testCardBitmap(600, 300),
      look: 'warm',
      size: SIZE,
    });
    const a = readPixels(remote);
    const b = readPixels(reference);
    remote.close();
    reference.close();
    local.dispose();

    expect([a.width, a.height]).toEqual([SIZE.widthPx, SIZE.heightPx]);
    const maxDiff = a.data.reduce((m, v, i) => Math.max(m, Math.abs(v - (b.data[i] ?? 0))), 0);
    expect(maxDiff).toBeLessThanOrEqual(1);
  });

  it('returns a JPEG blob and detaches the input bitmap when exporting through the worker', async () => {
    // prd 3.12.1: JPEG output of the same renderer
    const client = newClient();
    const bitmap = await flatBitmap(40, 40, [90, 120, 150]);

    const blob = await client.renderToJpeg({
      slide: makeSlide('fit'),
      bitmap,
      look: 'natural',
      size: SIZE,
    });

    expect(bitmap.width).toBe(0); // transferred to the worker
    expect(blob.type).toBe('image/jpeg');
    const image = await readBlobPixels(blob);
    expect([image.width, image.height]).toEqual([SIZE.widthPx, SIZE.heightPx]);
    expectRgbClose(pixelAt(image, SIZE.widthPx / 2, SIZE.heightPx / 2), [90, 120, 150], 4);
  });

  it('rejects with the worker AppError code when the render fails in the worker', async () => {
    // prd §4: E_INTERNAL crosses the worker boundary with its code
    const client = newClient();

    const error = await rejection(
      client.renderToBitmap({
        slide: makeSlide('fit'),
        bitmap: await flatBitmap(10, 10, [1, 2, 3]),
        look: 'natural',
        size: { widthPx: 5000, heightPx: 100 },
      }),
    );

    expect(error.code).toBe('E_INTERNAL');
  });

  it('rejects with E_CANCELLED when the signal aborts before the result arrives', async () => {
    // prd §4: E_CANCELLED
    const client = newClient();
    const controller = new AbortController();
    const pending = client.renderToBitmap({
      slide: makeSlide('fit'),
      bitmap: await testCardBitmap(600, 300),
      look: 'film',
      size: SIZE,
      signal: controller.signal,
    });

    controller.abort();
    const error = await rejection(pending);

    expect(error.code).toBe('E_CANCELLED');
  });

  it('rejects with E_CANCELLED and closes the bitmap when the signal is already aborted', async () => {
    // prd §4: E_CANCELLED; conventions §4: the input bitmap is closed on every path
    const client = newClient();
    const bitmap = await flatBitmap(10, 10, [1, 2, 3]);

    const error = await rejection(
      client.renderToBitmap({
        slide: makeSlide('fit'),
        bitmap,
        look: 'natural',
        size: SIZE,
        signal: AbortSignal.abort(),
      }),
    );

    expect(error.code).toBe('E_CANCELLED');
    expect(bitmap.width).toBe(0);
  });

  it('rejects pending renders with E_CANCELLED when disposed', async () => {
    // prd §4: E_CANCELLED
    const client = newClient();
    const pending = client.renderToBitmap({
      slide: makeSlide('fit'),
      bitmap: await testCardBitmap(600, 300),
      look: 'cinematic',
      size: SIZE,
    });

    client.dispose();
    const error = await rejection(pending);

    expect(error.code).toBe('E_CANCELLED');
  });

  it('terminates the worker and rejects later renders with E_INTERNAL when disposed', async () => {
    // prd §4: E_INTERNAL (use after dispose is a programming error); conventions §4: bitmap closed
    const fake = new FakeWorker();
    const client = newClient(fake.asWorker());
    const bitmap = await flatBitmap(10, 10, [1, 2, 3]);

    client.dispose();
    const error = await rejection(
      client.renderToBitmap({ slide: makeSlide('fit'), bitmap, look: 'natural', size: SIZE }),
    );

    expect(fake.terminated).toBe(true);
    expect(error.code).toBe('E_INTERNAL');
    expect(error.message).toMatch(/disposed/);
    expect(bitmap.width).toBe(0);
    expect(fake.posted.filter((m) => (m as { type: string }).type === 'render')).toEqual([]);
  });

  it('rejects later renders with E_INTERNAL and terminates the worker when the worker crashed', async () => {
    // prd §4: E_INTERNAL
    const fake = new FakeWorker();
    const client = newClient(fake.asWorker());
    fake.dispatchEvent(new ErrorEvent('error', { message: 'boom' }));
    const bitmap = await flatBitmap(10, 10, [1, 2, 3]);

    const error = await rejection(
      client.renderToBitmap({ slide: makeSlide('fit'), bitmap, look: 'natural', size: SIZE }),
    );

    expect(error.code).toBe('E_INTERNAL');
    expect(bitmap.width).toBe(0);
    expect(fake.terminated).toBe(true);
    expect(fake.posted.filter((m) => (m as { type: string }).type === 'render')).toEqual([]);
  });

  it('rejects pending renders with E_INTERNAL when a worker message cannot be decoded', async () => {
    // prd §4: E_INTERNAL
    const fake = new FakeWorker();
    const client = newClient(fake.asWorker());
    const pending = client.renderToBitmap({
      slide: makeSlide('fit'),
      bitmap: await flatBitmap(10, 10, [1, 2, 3]),
      look: 'natural',
      size: SIZE,
    });

    fake.dispatchEvent(new MessageEvent('messageerror'));
    const error = await rejection(pending);

    expect(error.code).toBe('E_INTERNAL');
    expect(fake.terminated).toBe(true);
  });

  it('rejects with an AppError, closes the bitmap and leaks nothing when postMessage throws', async () => {
    // prd §4: E_INTERNAL; conventions §4: bitmap closed, abort listener removed
    const fake = new FakeWorker();
    fake.failRender = true;
    const client = newClient(fake.asWorker());
    const controller = new AbortController();
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener');
    const bitmap = await flatBitmap(10, 10, [1, 2, 3]);

    const error = await rejection(
      client.renderToBitmap({
        slide: makeSlide('fit'),
        bitmap,
        look: 'natural',
        size: SIZE,
        signal: controller.signal,
      }),
    );
    const late = await flatBitmap(4, 4, [1, 2, 3]);
    fake.dispatchEvent(
      new MessageEvent('message', { data: { type: 'rendered', id: 1, result: late } }),
    );

    expect(error.code).toBe('E_INTERNAL');
    expect(bitmap.width).toBe(0);
    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(late.width).toBe(0); // id 1 is no longer pending: the stray result is closed
  });

  it('tells the worker to cancel the render when the signal aborts', async () => {
    const fake = new FakeWorker();
    const client = newClient(fake.asWorker());
    const controller = new AbortController();
    const pending = client.renderToBitmap({
      slide: makeSlide('fit'),
      bitmap: await flatBitmap(10, 10, [1, 2, 3]),
      look: 'natural',
      size: SIZE,
      signal: controller.signal,
    });

    controller.abort();
    const error = await rejection(pending);

    expect(error.code).toBe('E_CANCELLED');
    expect(fake.posted).toContainEqual({ type: 'cancel', id: 1 });
  });

  it('answers a queued render with E_CANCELLED when the worker receives cancel', async () => {
    // conventions §3: abort reaches the worker; the queued render is skipped
    const worker = newWorker();
    newClient(worker); // sends init and owns termination
    const first = await testCardBitmap(600, 300);
    const second = await flatBitmap(10, 10, [1, 2, 3]);
    const reply = replyFor(worker, 1002);
    const render = { slide: makeSlide('fit'), look: 'warm', size: EXPORT_MIN_SIZE, output: 'jpeg' };

    worker.postMessage({ type: 'render', id: 1001, ...render, bitmap: first }, [first]);
    worker.postMessage({ type: 'render', id: 1002, ...render, bitmap: second }, [second]);
    worker.postMessage({ type: 'cancel', id: 1002 });

    expect(await reply).toMatchObject({ type: 'failed', id: 1002, error: { code: 'E_CANCELLED' } });
  });

  it('rejects with E_INTERNAL when a LUT URL is not same-origin', async () => {
    // prd §4: E_INTERNAL; COEP: LUTs come from the app origin only (fetch: lutLoader.test.ts)
    const client = createRendererWorkerClient({
      lutUrls: { ...lutUrls, warm: 'https://example.invalid/warm.cube' },
    });
    clients.push(client);

    const error = await rejection(
      client.renderToBitmap({
        slide: makeSlide('fit'),
        bitmap: await flatBitmap(10, 10, [1, 2, 3]),
        look: 'warm',
        size: SIZE,
      }),
    );

    expect(error.code).toBe('E_INTERNAL');
    expect(error.details).toMatchObject({ lutId: 'warm', origin: 'https://example.invalid' });
  });

  it('answers an invalid render message with an E_INTERNAL failure when the slide is malformed', async () => {
    const worker = newWorker();
    newClient(worker); // sends init and owns termination
    const bitmap = await flatBitmap(10, 10, [1, 2, 3]);
    const reply = new Promise<unknown>((resolve) => {
      worker.addEventListener('message', (event: MessageEvent<unknown>) => resolve(event.data), {
        once: true,
      });
    });

    worker.postMessage(
      {
        type: 'render',
        id: 999,
        slide: { itemId: '' },
        look: 'natural',
        size: SIZE,
        output: 'bitmap',
        bitmap,
      },
      [bitmap],
    );

    expect(await reply).toMatchObject({ type: 'failed', id: 999, error: { code: 'E_INTERNAL' } });
  });

  it('renders the adjusted full frame in the worker with the same pixels as in-thread when given the same colour', async () => {
    // prd 3.20.7: the slide viewer's full-frame enhanced photo, same renderer as the slides
    const client = newClient();
    const local = new SlideRenderer({ loadLut: countingLutLoader().load });
    const color = { ...IDENTITY_COLOR, gamma: 0.8, shadows: 0.4, contrast: 0.2, vibrance: 0.2 };
    const size = { widthPx: 120, heightPx: 60 };
    const bitmap = await testCardBitmap(240, 120);

    const remote = await client.renderAdjusted({ bitmap, color, look: 'film', size });
    const reference = await local.renderAdjusted({
      bitmap: await testCardBitmap(240, 120),
      color,
      look: 'film',
      size,
    });
    const a = readPixels(remote);
    const b = readPixels(reference);
    remote.close();
    reference.close();
    local.dispose();

    expect(bitmap.width).toBe(0); // transferred to the worker
    expect([a.width, a.height]).toEqual([size.widthPx, size.heightPx]);
    const maxDiff = a.data.reduce((m, v, i) => Math.max(m, Math.abs(v - (b.data[i] ?? 0))), 0);
    expect(maxDiff).toBeLessThanOrEqual(1);
  });

  it('rejects an adjusted render with E_CANCELLED and closes the bitmap when the signal is already aborted', async () => {
    const client = newClient();
    const bitmap = await flatBitmap(10, 10, [1, 2, 3]);
    const controller = new AbortController();
    controller.abort();

    const error = await rejection(
      client.renderAdjusted({
        bitmap,
        color: IDENTITY_COLOR,
        look: 'natural',
        size: SIZE,
        signal: controller.signal,
      }),
    );

    expect(error.code).toBe('E_CANCELLED');
    expect(bitmap.width).toBe(0);
  });

  it('answers an invalid adjusted render with an E_INTERNAL failure when the colour is malformed', async () => {
    // prd 3.20.2 bounds are validated at the worker boundary (zod)
    const worker = newWorker();
    newClient(worker); // sends init and owns termination
    const bitmap = await flatBitmap(10, 10, [1, 2, 3]);
    const reply = replyFor(worker, 998);

    worker.postMessage(
      {
        type: 'renderAdjusted',
        id: 998,
        color: { ...IDENTITY_COLOR, gamma: 3 },
        look: 'natural',
        size: SIZE,
        bitmap,
      },
      [bitmap],
    );

    expect(await reply).toMatchObject({ type: 'failed', id: 998, error: { code: 'E_INTERNAL' } });
  });
});

describe('renderer worker', () => {
  let workers: Worker[] = [];

  afterEach(() => {
    workers.forEach((w) => w.terminate());
    workers = [];
  });

  /** A raw worker without a client: nothing is sent unless the test posts it. */
  function rawWorker(): Worker {
    const worker = newWorker();
    workers.push(worker);
    return worker;
  }

  async function postRender(worker: Worker, id: number): Promise<unknown> {
    const bitmap = await flatBitmap(10, 10, [90, 120, 150]);
    const reply = replyFor(worker, id);
    const render = { slide: makeSlide('fit'), look: 'natural', size: SIZE, output: 'bitmap' };
    worker.postMessage({ type: 'render', id, ...render, bitmap }, [bitmap]);
    const data = await reply;
    const result = (data as { readonly result?: unknown }).result;
    if (result instanceof ImageBitmap) result.close();
    return data;
  }

  it('answers a render with an E_INTERNAL failure when init was not received', async () => {
    // prd §4: E_INTERNAL (protocol misuse)
    const worker = rawWorker();

    const reply = await postRender(worker, 7);

    expect(reply).toMatchObject({
      type: 'failed',
      id: 7,
      error: { code: 'E_INTERNAL', message: 'Renderer worker is not initialized' },
    });
  });

  it('fails renders after dispose and renders again when re-initialized', async () => {
    // prd §4: E_INTERNAL after dispose; a new init replaces the disposed renderer
    const worker = rawWorker();
    worker.postMessage({ type: 'init', lutUrls });
    const before = await postRender(worker, 1);

    worker.postMessage({ type: 'dispose' });
    const disposed = await postRender(worker, 2);
    worker.postMessage({ type: 'init', lutUrls });
    const reinitialized = await postRender(worker, 3);

    expect(before).toMatchObject({ type: 'rendered', id: 1 });
    expect(disposed).toMatchObject({ type: 'failed', id: 2, error: { code: 'E_INTERNAL' } });
    expect(reinitialized).toMatchObject({ type: 'rendered', id: 3 });
  });
});
