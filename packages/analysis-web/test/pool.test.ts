import { AppError } from '@trip-pack/core';
import * as Comlink from 'comlink';
import { afterEach, describe, expect, it } from 'vitest';

import { type RgbaImage, tier2Metrics } from '../src/metrics';
import { createMetricsPool, measureTier1, measureTier2 } from '../src/metricsClient';
import {
  detectPoolEnv,
  MAX_POOL_WORKERS,
  poolSize,
  rethrowForTransfer,
  WorkerPool,
} from '../src/pool';

/**
 * In-process stand-in for a module worker: Comlink over a MessageChannel, plus `crash()` to emit
 * the `error` event a real worker fires on an uncaught exception.
 */
class FakeWorker extends EventTarget {
  terminated = false;
  private readonly port: MessagePort;

  constructor(api: object) {
    super();
    const { port1, port2 } = new MessageChannel();
    Comlink.expose(api, port2);
    port1.start();
    this.port = port1;
  }

  postMessage(message: unknown, transfer: Transferable[] = []): void {
    this.port.postMessage(message, transfer);
  }

  override addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
  ): void {
    if (listener === null) return;
    if (type === 'message') this.port.addEventListener(type, listener);
    else super.addEventListener(type, listener);
  }

  override removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
  ): void {
    if (listener === null) return;
    if (type === 'message') this.port.removeEventListener(type, listener);
    else super.removeEventListener(type, listener);
  }

  terminate(): void {
    this.terminated = true;
    this.port.close();
  }

  crash(): void {
    this.dispatchEvent(new Event('error', { cancelable: true }));
  }
}

type Deferred = { readonly promise: Promise<number>; resolve: (v: number) => void };

function deferred(): Deferred {
  let resolve: (v: number) => void = () => undefined;
  const promise = new Promise<number>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Test worker API: `hold(key)` resolves when the test resolves `gates[key]`. */
function testApi(gates: Map<string, Deferred>, started: string[]) {
  return {
    hold(key: string): Promise<number> {
      started.push(key);
      const gate = deferred();
      gates.set(key, gate);
      return gate.promise;
    },
    double(n: number): number {
      return n * 2;
    },
    failApp(): never {
      return rethrowForTransfer(new AppError('E_DECODE_FAILED', 'bad pixels'));
    },
    failPlain(): never {
      throw new Error('boom');
    },
  };
}

type TestApi = ReturnType<typeof testApi>;

let pools: Array<{ dispose(): void }> = [];

function makePool(size: number, extra: { crashError?: () => AppError; growAfter?: number } = {}) {
  const gates = new Map<string, Deferred>();
  const started: string[] = [];
  const workers: FakeWorker[] = [];
  const pool = new WorkerPool<TestApi>({
    size,
    createWorker: () => {
      const w = new FakeWorker(testApi(gates, started));
      workers.push(w);
      return w as unknown as Worker;
    },
    ...extra,
  });
  pools.push(pool);
  return { pool, gates, started, workers };
}

/** Waits until `predicate` holds, yielding to the message loop between checks. */
async function until(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && !predicate(); i++) {
    await new Promise<void>((r) => setTimeout(r, 0)); // yield to the message loop
  }
  expect(predicate()).toBe(true);
}

async function rejection(promise: Promise<unknown>): Promise<AppError> {
  const error: unknown = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AppError);
  return error as AppError;
}

afterEach(() => {
  for (const p of pools) p.dispose();
  pools = [];
});

describe('poolSize', () => {
  // prd 3.13: min(4, hardwareConcurrency − 1), ≥ 1; iOS: 1
  it.each([
    [1, 1],
    [2, 1],
    [3, 2],
    [4, 3],
    [5, 4],
    [8, 4],
    [32, 4],
    [0, 1],
    [Number.NaN, 1],
    [undefined, 1],
  ])('returns %s → %s workers when not on iOS', (hardwareConcurrency, expected) => {
    expect(poolSize({ hardwareConcurrency, isIOS: false })).toBe(expected);
  });

  it('returns 1 when on iOS regardless of cores', () => {
    // prd 3.13
    expect(poolSize({ hardwareConcurrency: 8, isIOS: true })).toBe(1);
  });

  it('never exceeds MAX_POOL_WORKERS', () => {
    expect(MAX_POOL_WORKERS).toBe(4);
  });
});

describe('detectPoolEnv', () => {
  it.each([
    [{ platform: 'iPhone', hardwareConcurrency: 6 }, true],
    [{ platform: 'iPad', hardwareConcurrency: 8 }, true],
    [{ platform: 'MacIntel', maxTouchPoints: 5, hardwareConcurrency: 8 }, true],
    [{ platform: 'MacIntel', maxTouchPoints: 0, hardwareConcurrency: 8 }, false],
    [{ platform: 'Win32', maxTouchPoints: 10, hardwareConcurrency: 8 }, false],
  ])('detects iOS=%s → %s', (nav, isIOS) => {
    expect(detectPoolEnv(nav)).toEqual({ hardwareConcurrency: nav.hardwareConcurrency, isIOS });
  });
});

describe('WorkerPool', () => {
  it('preloads only needed workers and reuses them without recording extra jobs', async () => {
    const { pool } = makePool(3);
    pool.warmup(2);
    pool.warmup(2);
    expect(pool.workerCount).toBe(2);
    expect(pool.activity.jobs).toBe(0);
    expect(await pool.run((api) => api.double(4))).toBe(8);
    expect(pool.activity.jobs).toBe(1);
    expect(pool.activity.peakWorkers).toBe(1);
    expect(pool.workerCount).toBe(2);
    pool.dispose();
    pool.warmup(3);
    expect(pool.workerCount).toBe(0);
  });
  it('grows a model pool only after sustained queueing, resetting after a short burst', async () => {
    const { pool, gates, started } = makePool(2, { growAfter: 2 });
    await Promise.all([1, 2].map((n) => pool.run((api) => api.double(n))));
    expect(pool.workerCount).toBe(1);
    const runs = ['a', 'b', 'c', 'd'].map((key) => pool.run((api) => api.hold(key)));
    await until(() => started.length === 1);
    gates.get('a')?.resolve(1);
    await until(() => started.length === 2);
    expect(pool.workerCount).toBe(1);
    gates.get('b')?.resolve(2);
    await until(() => started.length === 4);
    expect(pool.workerCount).toBe(2);
    gates.get('c')?.resolve(3);
    gates.get('d')?.resolve(4);
    expect(await Promise.all(runs)).toEqual([1, 2, 3, 4]);
  });

  it('sizes itself from env when no explicit size is given', () => {
    const pool = new WorkerPool<TestApi>({
      env: { hardwareConcurrency: 4 },
      createWorker: () => new FakeWorker({}) as unknown as Worker,
    });
    pools.push(pool);

    expect(pool.size).toBe(3);
  });

  it('returns the worker result when a task runs', async () => {
    const { pool } = makePool(2);

    const result = await pool.run((api) => api.double(21));

    expect(result).toBe(42);
  });

  it('starts workers lazily and runs at most `size` tasks at once', async () => {
    const { pool, gates, started } = makePool(2);
    expect(pool.workerCount).toBe(0);

    const runs = ['a', 'b', 'c'].map((k) => pool.run((api) => api.hold(k)));
    await until(() => started.length === 2);

    expect(pool.workerCount).toBe(2);
    expect(pool.queued).toBe(1);
    gates.get('a')?.resolve(1);
    await until(() => started.length === 3);
    gates.get('b')?.resolve(2);
    gates.get('c')?.resolve(3);
    expect(await Promise.all(runs)).toEqual([1, 2, 3]);
    expect(pool.workerCount).toBe(2);
  });

  it('rejects with E_CANCELLED and never runs a queued task when it is aborted', async () => {
    const { pool, gates, started } = makePool(1);
    const first = pool.run((api) => api.hold('a'));
    const controller = new AbortController();
    const second = pool.run((api) => api.hold('b'), { signal: controller.signal });
    await until(() => started.length === 1);

    controller.abort();

    expect((await rejection(second)).code).toBe('E_CANCELLED');
    gates.get('a')?.resolve(1);
    expect(await first).toBe(1);
    expect(started).toEqual(['a']);
  });

  it('terminates the worker and rejects with E_CANCELLED when a running task is aborted', async () => {
    // prd 3.13: on cancel terminate workers
    const { pool, started, workers } = makePool(1);
    const controller = new AbortController();
    const run = pool.run((api) => api.hold('a'), { signal: controller.signal });
    await until(() => started.length === 1);

    controller.abort();

    expect((await rejection(run)).code).toBe('E_CANCELLED');
    expect(workers[0]?.terminated).toBe(true);
    expect(pool.workerCount).toBe(0);
    expect(await pool.run((api) => api.double(2))).toBe(4);
    expect(workers).toHaveLength(2);
  });

  it('rejects with E_CANCELLED without starting a worker when the signal is already aborted', async () => {
    const { pool, workers } = makePool(1);

    const error = await rejection(
      pool.run((api) => api.double(1), { signal: AbortSignal.abort() }),
    );

    expect(error.code).toBe('E_CANCELLED');
    expect(workers).toHaveLength(0);
  });

  it('rejects with E_INTERNAL and replaces the worker when it crashes', async () => {
    const { pool, started, workers } = makePool(1);
    const run = pool.run((api) => api.hold('a'));
    await until(() => started.length === 1);

    workers[0]?.crash();

    expect((await rejection(run)).code).toBe('E_INTERNAL');
    expect(workers[0]?.terminated).toBe(true);
    expect(await pool.run((api) => api.double(3))).toBe(6);
  });

  it('rejects with the configured crashError when the worker crashes', async () => {
    const { pool, started, workers } = makePool(1, {
      crashError: () => new AppError('E_DECODE_FAILED', 'crashed'),
    });
    const run = pool.run((api) => api.hold('a'));
    await until(() => started.length === 1);

    workers[0]?.crash();

    expect((await rejection(run)).code).toBe('E_DECODE_FAILED');
  });

  /** Starts `hold(key)` on the single worker, crashes that worker and awaits the rejection. */
  async function crashNext(ctx: ReturnType<typeof makePool>, key: string): Promise<void> {
    const run = ctx.pool.run((api) => api.hold(key));
    await until(() => ctx.started.includes(key));
    ctx.workers[ctx.workers.length - 1]?.crash();
    await rejection(run);
  }

  it('fails the pool and rejects queued tasks when 3 fresh workers crash in a row', async () => {
    const ctx = makePool(1, { crashError: () => new AppError('E_DECODE_FAILED', 'crashed') });
    await crashNext(ctx, 'a');
    await crashNext(ctx, 'b');
    const third = ctx.pool.run((api) => api.hold('c'));
    const queued = ctx.pool.run((api) => api.double(1));
    await until(() => ctx.started.includes('c'));

    ctx.workers[2]?.crash();

    expect((await rejection(third)).code).toBe('E_DECODE_FAILED');
    const error = await rejection(queued);
    expect(error.code).toBe('E_INTERNAL');
    expect(error.details?.reason).toBe('pool_failed');
    expect(ctx.pool.failed).toBe(error);
    expect((await rejection(ctx.pool.run((api) => api.double(2)))).details?.reason).toBe(
      'pool_failed',
    );
    expect(ctx.workers.every((w) => w.terminated)).toBe(true);
  });

  it('resets after a success and ignores the crash of a worker that completed a task', async () => {
    const ctx = makePool(1);
    await crashNext(ctx, 'a');
    await crashNext(ctx, 'b');
    expect(await ctx.pool.run((api) => api.double(2))).toBe(4);
    await crashNext(ctx, 'c'); // proven worker: not counted
    await crashNext(ctx, 'd');
    await crashNext(ctx, 'e');
    expect(ctx.pool.failed).toBeNull();

    await crashNext(ctx, 'f');

    expect(ctx.pool.failed?.details?.reason).toBe('pool_failed');
  });

  it('rebuilds the AppError a worker rethrows with rethrowForTransfer', async () => {
    const { pool } = makePool(1);

    const error = await rejection(pool.run((api) => api.failApp()));

    expect(error.code).toBe('E_DECODE_FAILED');
    expect(error.message).toBe('bad pixels');
  });

  it('wraps a plain worker error into E_INTERNAL', async () => {
    const { pool } = makePool(1);

    const error = await rejection(pool.run((api) => api.failPlain()));

    expect(error.code).toBe('E_INTERNAL');
  });

  it('rejects with E_INTERNAL when the worker cannot be created', async () => {
    const pool = new WorkerPool<TestApi>({
      size: 1,
      createWorker: () => {
        throw new Error('no workers');
      },
    });
    pools.push(pool);

    const error = await rejection(pool.run((api) => api.double(1)));

    expect(error.code).toBe('E_INTERNAL');
  });

  it('cancels queued and running tasks and terminates workers when disposed', async () => {
    const { pool, started, workers } = makePool(1);
    const running = pool.run((api) => api.hold('a'));
    const queued = pool.run((api) => api.hold('b'));
    await until(() => started.length === 1);

    pool.dispose();

    expect((await rejection(running)).code).toBe('E_CANCELLED');
    expect((await rejection(queued)).code).toBe('E_CANCELLED');
    expect(workers[0]?.terminated).toBe(true);
    expect((await rejection(pool.run((api) => api.double(1)))).code).toBe('E_CANCELLED');
  });

  it('passes a result that arrives after cancellation to disposeLate', async () => {
    const { pool } = makePool(1);
    const controller = new AbortController();
    const late = deferred();
    const disposed: number[] = [];
    const run = pool.run(() => late.promise, {
      signal: controller.signal,
      disposeLate: (v) => disposed.push(v),
    });

    controller.abort();
    late.resolve(7);

    expect((await rejection(run)).code).toBe('E_CANCELLED');
    await until(() => disposed.length === 1);
    expect(disposed).toEqual([7]);
  });
});

describe('measureTier1 / measureTier2', () => {
  function metricsPool() {
    // Same RPC surface as metrics.worker.ts, without OffscreenCanvas (node env).
    const api = {
      tier1: (input: RgbaImage) => ({
        dHash: 5n,
        hist: new Float32Array(64),
        bytes: input.data.byteLength,
      }),
      tier2: (input: RgbaImage) => tier2Metrics(input),
    };
    const pool = createMetricsPool({
      size: 1,
      createWorker: () => new FakeWorker(api) as unknown as Worker,
    });
    pools.push(pool);
    return pool;
  }

  function img(): RgbaImage {
    const data = new Uint8ClampedArray(4 * 4 * 4).map((_, i) => (i * 37) % 256);
    return { data, width: 4, height: 4 };
  }

  it('returns the worker tier-2 metrics and transfers the pixel buffer', async () => {
    const pool = metricsPool();
    const input = img();
    const expected = tier2Metrics(img());

    const result = await measureTier2(pool, input);

    expect(result).toEqual(expected);
    expect(input.data.byteLength).toBe(0); // detached: transferred, not copied
  });

  it('copies pixels that are a view into a larger buffer before transferring them', async () => {
    const pool = metricsPool();
    const backing = new Uint8ClampedArray(8 + 4 * 4 * 4);
    backing.set(img().data, 8);
    const input = { data: backing.subarray(8), width: 4, height: 4 };

    const result = await measureTier2(pool, input);

    expect(result).toEqual(tier2Metrics(img()));
    expect(backing.byteLength).toBe(8 + 64); // the caller's larger buffer is not detached
  });

  it('sends the whole pixel buffer to the worker for tier 1', async () => {
    const pool = metricsPool();

    const result = await measureTier1(pool, img());

    expect(result).toMatchObject({ dHash: 5n, bytes: 64 });
  });

  it('rejects with E_CANCELLED when the signal is already aborted', async () => {
    const pool = metricsPool();

    const error = await rejection(measureTier2(pool, img(), AbortSignal.abort()));

    expect(error.code).toBe('E_CANCELLED');
  });
});
