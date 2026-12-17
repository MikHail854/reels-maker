import 'fake-indexeddb/auto';

import {
  ANALYSIS_VERSION,
  AppError,
  EMPTY_PLAN_OVERRIDES,
  HIST_BINS,
  type ItemFeatures,
  type PlanOverrides,
  TONE_HIST_BINS,
} from '@trip-pack/core';
import type * as IdbModule from 'idb';
import { openDB } from 'idb';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  type AnalysisCache,
  type AnalysisCacheOptions,
  CACHE_SCHEMA_VERSION,
  clearAnalysisFeatures,
  openClipCache,
  computeTripKey,
  openAnalysisCache,
  tripKeyInput,
} from '../src/cache';
import { DHASH_MAX, hist, tier1, tier2, tone } from './factories';

/** When set, the mocked `openDB` reports the open as blocked by another connection. */
const idbMock = vi.hoisted(() => ({ fireBlocked: false }));

vi.mock('idb', async (importOriginal) => {
  const actual = await importOriginal<typeof IdbModule>();
  const openDBPassThrough: typeof actual.openDB = (name, version, callbacks) => {
    if (idbMock.fireBlocked) {
      queueMicrotask(() =>
        callbacks?.blocked?.(
          version ?? 1,
          version ?? 1,
          new Event('blocked') as IDBVersionChangeEvent,
        ),
      );
    }
    return actual.openDB(name, version, callbacks);
  };
  return { ...actual, openDB: openDBPassThrough };
});

const MODEL_TAG = 'clip-b32:int8:wasm|aes-v1|face-v1';

let dbCounter = 0;
function uniqueDbName(): string {
  dbCounter += 1;
  return `cache-test-${dbCounter}`;
}

/** Spies on `IDBDatabase#transaction` (calls through) and counts readwrite `features` ones. */
function spyOnFeatureWrites() {
  const spy = vi.spyOn(IDBDatabase.prototype, 'transaction');
  return () =>
    spy.mock.calls.filter(([store, mode]) => store === 'features' && mode === 'readwrite').length;
}

const openCaches: AnalysisCache[] = [];
async function open(options: Partial<AnalysisCacheOptions> & { dbName: string }) {
  const cache = await openAnalysisCache({ modelTag: MODEL_TAG, ...options });
  openCaches.push(cache);
  return cache;
}

function quotaError(): DOMException {
  return new DOMException('The quota has been exceeded.', 'QuotaExceededError');
}

type PutArgs = Parameters<IDBObjectStore['put']>;
type PutFn = (this: IDBObjectStore, ...args: PutArgs) => IDBRequest<IDBValidKey>;

/** Spies on `IDBObjectStore#put`, giving the implementation access to the real method. */
function spyOnPut(impl: (store: IDBObjectStore, args: PutArgs, realPut: PutFn) => IDBRequest) {
  const realPut = Object.getOwnPropertyDescriptor(IDBObjectStore.prototype, 'put')?.value as PutFn;
  return vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    ...args: PutArgs
  ) {
    return impl(this, args, realPut) as IDBRequest<IDBValidKey>;
  });
}

const OVERRIDES: PlanOverrides = {
  version: 1,
  carousels: { 'ch-1': { removed: ['a.jpg:1:2'], title: 'Day 1', coverId: 'b.jpg:3:4' } },
  restored: ['c.jpg:5:6'],
  clearedSuspects: [],
  confirmedSuspects: [],
};

afterEach(() => {
  for (const cache of openCaches.splice(0)) cache.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  idbMock.fireBlocked = false;
});

describe('openAnalysisCache features', () => {
  it('round-trips tier-2 features exactly (bigint, Float32Array, faces) when stored', async () => {
    // prd 3.9.1
    const dbName = uniqueDbName();
    const features = tier2({ dHash: DHASH_MAX });
    const writer = await open({ dbName });
    await writer.putFeatures([{ itemId: 'a.jpg:10:20', features }]);
    writer.close();

    const reader = await open({ dbName });
    const read = (await reader.getFeatures(['a.jpg:10:20'])).get('a.jpg:10:20');

    expect(read).toEqual(features);
    expect(read?.hist).toBeInstanceOf(Float32Array);
  });

  it('round-trips tone (Float32Array luma histogram, midMean) when stored (prd 3.20.1)', async () => {
    const cache = await open({ dbName: uniqueDbName() });
    const features = tier2({ tone: tone(3) });
    await cache.putFeatures([{ itemId: 'a', features }]);

    const read = (await cache.getFeatures(['a'])).get('a');

    expect(read?.tone).toEqual(tone(3));
    expect(read?.tone?.lumaHist).toBeInstanceOf(Float32Array);
  });

  it('round-trips a null tone when an item without tier 2 is stored (prd 3.20.1)', async () => {
    const cache = await open({ dbName: uniqueDbName() });
    await cache.putFeatures([{ itemId: 'a', features: tier1({ tone: null }) }]);

    const read = (await cache.getFeatures(['a'])).get('a');

    expect(read?.tone).toBeNull();
  });

  it('reads a record without tone with the key absent when it was cached before tone existed', async () => {
    // prd 3.20.1: optional field, analysisVersion unchanged
    const { tone: _tone, ...old } = tier2();
    const cache = await open({ dbName: uniqueDbName() });
    await cache.putFeatures([{ itemId: 'a', features: old }]);

    const read = (await cache.getFeatures(['a'])).get('a');

    expect(read).toBeDefined();
    expect(read !== undefined && 'tone' in read).toBe(false);
  });

  it('stores a compact copy when the tone histogram is a view over a larger buffer', async () => {
    const cache = await open({ dbName: uniqueDbName() });
    const big = new Float32Array(TONE_HIST_BINS * 2);
    big.set(tone(2).lumaHist, TONE_HIST_BINS);
    const view = big.subarray(TONE_HIST_BINS);
    await cache.putFeatures([
      { itemId: 'a', features: tier2({ tone: { ...tone(2), lumaHist: view } }) },
    ]);

    const read = (await cache.getFeatures(['a'])).get('a');

    expect(read?.tone?.lumaHist.buffer.byteLength).toBe(TONE_HIST_BINS * 4);
    expect(Array.from(read?.tone?.lumaHist ?? [])).toEqual(Array.from(tone(2).lumaHist));
  });

  it('treats a stored record as missing when its tone histogram has the wrong length', async () => {
    const cache = await open({ dbName: uniqueDbName() });
    const bad = tier2({ tone: { ...tone(), lumaHist: new Float32Array(32) } });
    await cache.putFeatures([{ itemId: 'a', features: bad }]);

    const read = await cache.getFeatures(['a']);

    expect(read.size).toBe(0);
  });

  it('round-trips nulls when only tier-1 features without a model are stored', async () => {
    // prd 3.9.1
    const cache = await open({ dbName: uniqueDbName() });
    const features = tier1({ dHash: 0n, embedding: null, aesthetic: null, zeroShot: null });
    await cache.putFeatures([{ itemId: 'v.mp4:1:1', features }]);

    const read = (await cache.getFeatures(['v.mp4:1:1'])).get('v.mp4:1:1');

    expect(read).toEqual(features);
  });

  it('reads features and posterless markers together, ignoring missing records', async () => {
    const cache = await open({ dbName: uniqueDbName() });
    const features = tier1();
    await cache.putFeatures([{ itemId: 'photo', features }]);
    await cache.putPosterless(['video']);
    const records = await cache.getAnalysis?.(['video', 'missing', 'photo']);
    expect(records?.features).toEqual(new Map([['photo', features]]));
    expect(records?.posterless).toEqual(new Set(['video']));
  });

  it('marks a video as posterless without returning it as features (prd 3.2.3)', async () => {
    const cache = await open({ dbName: uniqueDbName() });
    await cache.putPosterless(['v.mov:1:1']);

    const posterless = await cache.getPosterless(['v.mov:1:1', 'w.mov:1:1']);
    const features = await cache.getFeatures(['v.mov:1:1']);

    expect([...posterless]).toEqual(['v.mov:1:1']);
    expect(features.size).toBe(0);
  });

  it('replaces the tier-1 record when tier-2 features are written later for the same item', async () => {
    // prd 3.9.1
    const cache = await open({ dbName: uniqueDbName() });
    await cache.putFeatures([{ itemId: 'a', features: tier1() }]);

    await cache.putFeatures([{ itemId: 'a', features: tier2() }]);

    expect((await cache.getFeatures(['a'])).get('a')).toEqual(tier2());
  });

  it('returns only cached ids when some ids were never stored', async () => {
    // prd 3.9.1: only new/changed files are analyzed
    const cache = await open({ dbName: uniqueDbName() });
    await cache.putFeatures([{ itemId: 'old', features: tier1() }]);

    const read = await cache.getFeatures(['old', 'new']);

    expect([...read.keys()]).toEqual(['old']);
  });

  it('reads an empty map without opening a transaction when no ids are requested', async () => {
    const cache = await open({ dbName: uniqueDbName() });
    const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction');

    const read = await cache.getFeatures([]);

    expect(read.size).toBe(0);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('stores a compact copy when the histogram is a view over a larger buffer', async () => {
    const cache = await open({ dbName: uniqueDbName() });
    const big = new Float32Array(HIST_BINS * 3);
    big.set(hist(3), HIST_BINS);
    const view = big.subarray(HIST_BINS, HIST_BINS * 2);
    await cache.putFeatures([{ itemId: 'a', features: tier1({ hist: view }) }]);

    const read = (await cache.getFeatures(['a'])).get('a');

    expect(read?.hist.buffer.byteLength).toBe(HIST_BINS * 4);
    expect(Array.from(read?.hist ?? [])).toEqual(Array.from(hist(3)));
  });

  it('stores a compact copy when the embedding is a view over a larger buffer', async () => {
    const cache = await open({ dbName: uniqueDbName() });
    const big = Float32Array.from([9, 9, 0.6, 0.8, 0, 0, 9]);
    const view = big.subarray(2, 6);
    await cache.putFeatures([{ itemId: 'a', features: tier1({ embedding: view }) }]);

    const read = (await cache.getFeatures(['a'])).get('a');

    expect(read?.embedding?.buffer.byteLength).toBe(4 * view.length);
    expect(Array.from(read?.embedding ?? [])).toEqual(Array.from(view));
  });

  it('writes in transactions of 100 entries when more entries than one batch are written', async () => {
    // reels-media-pipeline §0: ≈100 items per transaction
    const cache = await open({ dbName: uniqueDbName() });
    const writes = spyOnFeatureWrites();
    const ids = Array.from({ length: 250 }, (_, i) => `img${i}.jpg:${i}:0`);

    await cache.putFeatures(ids.map((itemId) => ({ itemId, features: tier1() })));

    expect(writes()).toBe(3);
    expect((await cache.getFeatures(ids)).size).toBe(250);
  });

  it('writes one transaction when exactly one batch of entries is written', async () => {
    const cache = await open({ dbName: uniqueDbName() });
    const writes = spyOnFeatureWrites();
    const ids = Array.from({ length: 100 }, (_, i) => `img${i}.jpg:${i}:0`);

    await cache.putFeatures(ids.map((itemId) => ({ itemId, features: tier1() })));

    expect(writes()).toBe(1);
  });

  it('misses cached features when the analysis version is bumped', async () => {
    // prd 3.9.1: a version bump invalidates
    const dbName = uniqueDbName();
    const v1 = await open({ dbName, analysisVersion: 1 });
    await v1.putFeatures([{ itemId: 'a', features: tier1({ analysisVersion: 1 }) }]);
    v1.close();

    const v2 = await open({ dbName, analysisVersion: 2 });

    expect((await v2.getFeatures(['a'])).size).toBe(0);
  });

  it('prunes features of older analysis versions when opened', async () => {
    // prd 3.9.1
    const dbName = uniqueDbName();
    const v1 = await open({ dbName, analysisVersion: 1 });
    await v1.putFeatures([{ itemId: 'a', features: tier1({ analysisVersion: 1 }) }]);
    v1.close();
    (await open({ dbName, analysisVersion: 2 })).close();

    const v1Again = await open({ dbName, analysisVersion: 1 });

    expect((await v1Again.getFeatures(['a'])).size).toBe(0);
  });

  it('prunes features of newer analysis versions when opened', async () => {
    // prd 3.9.1: features of any other version are invalid (e.g. after an app rollback)
    const dbName = uniqueDbName();
    const v2 = await open({ dbName, analysisVersion: 2 });
    await v2.putFeatures([{ itemId: 'a', features: tier1({ analysisVersion: 2 }) }]);
    v2.close();
    (await open({ dbName, analysisVersion: 1 })).close();

    const v2Again = await open({ dbName, analysisVersion: 2 });

    expect((await v2Again.getFeatures(['a'])).size).toBe(0);
  });

  it('treats a stored record of another analysis version as missing when it is read', async () => {
    // prd 3.9.1
    const dbName = uniqueDbName();
    (await open({ dbName })).close();
    const raw = await openDB(dbName, CACHE_SCHEMA_VERSION);
    await raw.put('features', tier1({ analysisVersion: ANALYSIS_VERSION + 1 }), [
      ANALYSIS_VERSION,
      MODEL_TAG,
      'a',
    ]);
    raw.close();

    const cache = await open({ dbName });

    expect((await cache.getFeatures(['a'])).size).toBe(0);
  });

  it('skips entries whose analysisVersion differs from the cache version when writing', async () => {
    // prd 3.9.1
    const cache = await open({ dbName: uniqueDbName(), analysisVersion: 2 });

    await cache.putFeatures([{ itemId: 'a', features: tier1({ analysisVersion: 1 }) }]);

    expect((await cache.getFeatures(['a'])).size).toBe(0);
  });

  it('misses cached features when the model tag changes and keeps them for the old tag', async () => {
    // prd 3.9.1 + planning §3: the key includes model, variant and execution provider
    const dbName = uniqueDbName();
    const wasm = await open({ dbName, modelTag: 'clip:int8:wasm' });
    await wasm.putFeatures([{ itemId: 'a', features: tier1() }]);
    wasm.close();

    const fp16 = await open({ dbName, modelTag: 'clip:fp16:wasm' });
    const missed = await fp16.getFeatures(['a']);
    fp16.close();
    const again = await open({ dbName, modelTag: 'clip:int8:wasm' });

    expect(missed.size).toBe(0);
    expect((await again.getFeatures(['a'])).size).toBe(1);
  });

  it('treats an invalid stored record as missing when it is read', async () => {
    const dbName = uniqueDbName();
    (await open({ dbName })).close();
    const raw = await openDB(dbName, CACHE_SCHEMA_VERSION);
    await raw.put('features', { analysisVersion: ANALYSIS_VERSION, dHash: 'oops' }, [
      ANALYSIS_VERSION,
      MODEL_TAG,
      'a',
    ]);
    raw.close();

    const cache = await open({ dbName });

    expect((await cache.getFeatures(['a'])).size).toBe(0);
    expect(cache.enabled).toBe(true);
  });

  it('throws E_INTERNAL when the model tag is empty', async () => {
    await expect(openAnalysisCache({ modelTag: '', dbName: uniqueDbName() })).rejects.toSatisfy(
      (e) => e instanceof AppError && e.code === 'E_INTERNAL',
    );
  });
});

describe('openAnalysisCache overrides', () => {
  it('clears feature and CLIP caches while retaining manual edits', async () => {
    const dbName = uniqueDbName();
    const cache = await open({ dbName });
    const clip = await openClipCache('model', dbName);
    try {
      await cache.putOverrides('trip', OVERRIDES);
      await cache.putFeatures([{ itemId: 'a', features: tier1({ tone: null }) }]);
      await clip.put('pixels', new Float32Array([1]));
      expect((await cache.getFeatures(['a'])).size).toBe(1);
      await clearAnalysisFeatures(dbName);
      expect((await cache.getFeatures(['a'])).size).toBe(0);
      expect(await clip.get('pixels')).toBeNull();
      expect(await cache.getOverrides('trip')).toEqual(OVERRIDES);
    } finally {
      clip.close();
      cache.close();
    }
  });
  it('restores overrides when the same trip key is opened again', async () => {
    // prd 3.9.2
    const dbName = uniqueDbName();
    const tripKey = await computeTripKey(['b', 'a']);
    const writer = await open({ dbName });
    await writer.putOverrides(tripKey, OVERRIDES);
    writer.close();

    const reader = await open({ dbName });

    expect(await reader.getOverrides(await computeTripKey(['a', 'b']))).toEqual(OVERRIDES);
  });

  it('returns null when no overrides were stored for the trip key', async () => {
    // prd 3.9.2
    const cache = await open({ dbName: uniqueDbName() });
    await cache.putOverrides('trip-1', EMPTY_PLAN_OVERRIDES);

    expect(await cache.getOverrides('trip-2')).toBeNull();
  });

  it('returns null when the stored overrides are corrupt', async () => {
    // prd 3.9.2
    const dbName = uniqueDbName();
    (await open({ dbName })).close();
    const raw = await openDB(dbName, CACHE_SCHEMA_VERSION);
    await raw.put('overrides', { version: 99, carousels: 'x' }, 'trip-1');
    raw.close();

    const cache = await open({ dbName });

    expect(await cache.getOverrides('trip-1')).toBeNull();
  });
});

describe('trip key', () => {
  it('returns the same key when ids are reordered or duplicated', async () => {
    // prd 3.9.2: hash of sorted item ids
    const a = await computeTripKey(['x.jpg:1:1', 'b.jpg:2:2', 'a.jpg:3:3']);
    const b = await computeTripKey(['a.jpg:3:3', 'x.jpg:1:1', 'b.jpg:2:2', 'a.jpg:3:3']);

    expect(a).toBe(b);
  });

  it('returns a different key when the item set differs', async () => {
    // prd 3.9.2
    expect(await computeTripKey(['a', 'b'])).not.toBe(await computeTripKey(['a', 'c']));
  });

  it('sorts unique ids by code units and joins them by newlines when building the key input', () => {
    // prd 3.9.2
    expect(tripKeyInput(['b', 'a', 'B', 'a'])).toBe('B\na\nb');
  });

  it('returns the lowercase hex SHA-256 of the key input when hashing', async () => {
    // prd 3.9.2
    expect(await computeTripKey(['abc'])).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('computeTripKey errors', () => {
  it('throws E_INTERNAL when WebCrypto is missing', async () => {
    vi.stubGlobal('crypto', {});

    await expect(computeTripKey(['a'])).rejects.toSatisfy(
      (e) => e instanceof AppError && e.code === 'E_INTERNAL',
    );
  });
});

describe('openAnalysisCache degraded mode', () => {
  it('warns E_STORAGE_QUOTA once and stops caching when the quota is exceeded', async () => {
    // prd 3.9.3
    const onWarning = vi.fn();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const cache = await open({ dbName: uniqueDbName(), onWarning });
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw quotaError();
    });

    await cache.putFeatures([{ itemId: 'a', features: tier1() }]);
    await cache.putFeatures([{ itemId: 'b', features: tier1() }]);
    await cache.putOverrides('trip', OVERRIDES);

    expect(onWarning).toHaveBeenCalledTimes(1);
    expect(cache.warnings).toHaveLength(1);
    expect(cache.warnings[0]?.code).toBe('E_STORAGE_QUOTA');
    expect(cache.warnings[0]?.severity).toBe('warning');
    expect(cache.warnings[0]?.details).toEqual({ reason: 'quota' });
    expect(cache.enabled).toBe(false);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('degrades with reason "quota" when the transaction aborts with QuotaExceededError', async () => {
    // prd 3.9.3: browsers report quota at commit — requests reject with AbortError, tx.error is
    // QuotaExceededError. `_abort(name)` is fake-indexeddb's internal abort-with-error step.
    const cache = await open({ dbName: uniqueDbName() });
    spyOnPut((store, args, realPut) => {
      const request = realPut.apply(store, args);
      (store.transaction as unknown as { _abort(name: string): void })._abort('QuotaExceededError');
      return request;
    });

    await cache.putFeatures([{ itemId: 'a', features: tier1() }]);

    expect(cache.warnings.map((w) => [w.code, w.details?.reason])).toEqual([
      ['E_STORAGE_QUOTA', 'quota'],
    ]);
    expect(cache.enabled).toBe(false);
  });

  it('degrades with reason "quota" when writing overrides aborts with QuotaExceededError', async () => {
    // prd 3.9.3
    const cache = await open({ dbName: uniqueDbName() });
    spyOnPut((store, args, realPut) => {
      const request = realPut.apply(store, args);
      (store.transaction as unknown as { _abort(name: string): void })._abort('QuotaExceededError');
      return request;
    });

    await cache.putOverrides('trip', OVERRIDES);

    expect(cache.warnings.map((w) => w.details?.reason)).toEqual(['quota']);
  });

  it('degrades and logs once when a write fails with a programming error', async () => {
    // prd 3.9.3 + reels-conventions §3: unexpected errors are logged once
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const cache = await open({ dbName: uniqueDbName() });
    const notCloneable = { ...tier1(), extra: () => 1 } as unknown as ItemFeatures;

    await cache.putFeatures([{ itemId: 'a', features: notCloneable }]);
    await cache.putFeatures([{ itemId: 'b', features: notCloneable }]);

    expect(cache.warnings.map((w) => [w.code, w.details?.reason])).toEqual([
      ['E_STORAGE_QUOTA', 'failed'],
    ]);
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalledWith(
      '[analysis-cache] unexpected',
      expect.objectContaining({ name: 'DataCloneError' }),
    );
  });

  it('continues without caching when the quota was exceeded', async () => {
    // prd 3.9.3
    const cache = await open({ dbName: uniqueDbName() });
    await cache.putFeatures([{ itemId: 'a', features: tier1() }]);
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw quotaError();
    });
    await cache.putOverrides('trip', OVERRIDES);

    const features = await cache.getFeatures(['a']);
    const overrides = await cache.getOverrides('trip');

    expect(features.size).toBe(0);
    expect(overrides).toBeNull();
  });

  it('stops writing the remaining batches when a batch hits the quota', async () => {
    // prd 3.9.3
    const dbName = uniqueDbName();
    const cache = await open({ dbName });
    let calls = 0;
    const put = spyOnPut((store, args, realPut) => {
      calls += 1;
      if (calls > 100) throw quotaError();
      return realPut.apply(store, args);
    });
    const ids = Array.from({ length: 300 }, (_, i) => `i${i}`);

    await cache.putFeatures(ids.map((itemId) => ({ itemId, features: tier1() })));
    put.mockRestore();
    const reader = await open({ dbName });

    expect(calls).toBe(101);
    expect((await reader.getFeatures(ids)).size).toBe(100);
  });

  it('degrades with reason "failed" when a write transaction aborts for another reason', async () => {
    // prd 3.9.3
    const cache = await open({ dbName: uniqueDbName() });
    spyOnPut((store, args, realPut) => {
      const request = realPut.apply(store, args);
      store.transaction.abort();
      return request;
    });

    await cache.putFeatures([{ itemId: 'a', features: tier1() }]);

    expect(cache.warnings.map((w) => [w.code, w.details?.reason])).toEqual([
      ['E_STORAGE_QUOTA', 'failed'],
    ]);
    expect(cache.enabled).toBe(false);
  });

  it('opens in no-op mode with a warning when IndexedDB is unavailable', async () => {
    // prd 3.9.3: continue without caching
    vi.stubGlobal('indexedDB', undefined);

    const cache = await open({ dbName: uniqueDbName() });
    await cache.putFeatures([{ itemId: 'a', features: tier1() }]);

    expect(cache.enabled).toBe(false);
    expect(cache.warnings.map((w) => [w.code, w.details?.reason])).toEqual([
      ['E_STORAGE_QUOTA', 'unavailable'],
    ]);
    expect((await cache.getFeatures(['a'])).size).toBe(0);
  });

  it('opens in no-op mode without rejecting when the indexedDB getter throws', async () => {
    // prd 3.9.3; sandboxed frames: accessing `indexedDB` throws SecurityError
    const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      get() {
        throw new DOMException('denied', 'SecurityError');
      },
    });
    try {
      const cache = await open({ dbName: uniqueDbName() });

      expect(cache.enabled).toBe(false);
      expect(cache.warnings.map((w) => [w.code, w.details?.reason])).toEqual([
        ['E_STORAGE_QUOTA', 'unavailable'],
      ]);
    } finally {
      if (original !== undefined) Object.defineProperty(globalThis, 'indexedDB', original);
    }
  });

  it('opens in no-op mode with a warning when opening the database throws', async () => {
    // prd 3.9.3
    vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new DOMException('private mode', 'InvalidStateError');
    });

    const cache = await open({ dbName: uniqueDbName() });

    expect(cache.enabled).toBe(false);
    expect(cache.warnings.map((w) => [w.code, w.details?.reason])).toEqual([
      ['E_STORAGE_QUOTA', 'unavailable'],
    ]);
    expect(await cache.getOverrides('trip')).toBeNull();
  });

  it('opens in no-op mode with reason "quota" when opening the database exceeds the quota', async () => {
    // prd 3.9.3
    vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw quotaError();
    });

    const cache = await open({ dbName: uniqueDbName() });

    expect(cache.enabled).toBe(false);
    expect(cache.warnings.map((w) => [w.code, w.details?.reason])).toEqual([
      ['E_STORAGE_QUOTA', 'quota'],
    ]);
  });

  it('opens in no-op mode and closes the late connection when the open is blocked', async () => {
    // prd 3.9.3: another tab holds an older connection and blocks the upgrade
    const close = vi.spyOn(IDBDatabase.prototype, 'close');
    idbMock.fireBlocked = true;

    const cache = await open({ dbName: uniqueDbName() });

    expect(cache.enabled).toBe(false);
    expect(cache.warnings.map((w) => [w.code, w.details?.reason])).toEqual([
      ['E_STORAGE_QUOTA', 'blocked'],
    ]);
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  });

  it('opens in no-op mode when the database has a newer schema version', async () => {
    // prd 3.9.3
    const dbName = uniqueDbName();
    (await openDB(dbName, CACHE_SCHEMA_VERSION + 1)).close();

    const cache = await open({ dbName });

    expect(cache.enabled).toBe(false);
    expect(cache.warnings.map((w) => w.details?.reason)).toEqual(['unavailable']);
  });

  it('gives up its connection with a warning when another tab upgrades the schema', async () => {
    // prd 3.9.3
    const dbName = uniqueDbName();
    const cache = await open({ dbName });

    const newer = await openDB(dbName, CACHE_SCHEMA_VERSION + 1);
    newer.close();

    expect(cache.enabled).toBe(false);
    expect(cache.warnings.map((w) => w.details?.reason)).toEqual(['lost']);
  });
});

describe('AnalysisCache.close', () => {
  it('turns the cache into a no-op without a warning when closed', async () => {
    const cache = await open({ dbName: uniqueDbName() });
    await cache.putFeatures([{ itemId: 'a', features: tier1() }]);

    cache.close();
    cache.close();
    await cache.putOverrides('trip', OVERRIDES);

    expect(cache.enabled).toBe(false);
    expect(cache.warnings).toHaveLength(0);
    expect((await cache.getFeatures(['a'])).size).toBe(0);
    expect(await cache.getOverrides('trip')).toBeNull();
  });
});
