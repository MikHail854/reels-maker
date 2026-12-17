import 'fake-indexeddb/auto';

import { AppError, type MediaItem } from '@trip-pack/core';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  type AnalysisProgress,
  analysisModelTag,
  analyzeTrip,
  type AnalysisServices,
  type AnalyzeTripOptions,
  type ModelIdentities,
} from '../src/analyzeTrip';
import { type AnalysisCache, openAnalysisCache } from '../src/cache';
import type { EmbeddingClient } from '../src/embedClient';
import {
  bitmaps,
  type Calls,
  EMBED_ID,
  FACES_ID,
  type FakeServicesOptions,
  fakeServices,
  filesOf,
  newCalls,
  ONE_FACE,
  photo,
  resetFakes,
  screenshot,
  TONE,
  video,
} from './analyzeTripHelpers';

const EXPECTED: ModelIdentities = { embedding: EMBED_ID, faces: FACES_ID };

let dbName = '';
let dbCounter = 0;

beforeEach(() => {
  resetFakes();
  dbCounter += 1;
  dbName = `analyze-trip-test-${String(dbCounter)}`;
});

function openCache(modelTag: string, onWarning: (w: AppError) => void): Promise<AnalysisCache> {
  return openAnalysisCache({ modelTag, dbName, onWarning });
}

function run(
  items: ReadonlyArray<MediaItem>,
  calls: Calls,
  services: FakeServicesOptions = {},
  extra: Partial<AnalyzeTripOptions> = {},
) {
  return analyzeTrip({
    items,
    files: filesOf(items),
    createServices: fakeServices(calls, services),
    expected: EXPECTED,
    openCache,
    ...extra,
  });
}

async function rejection(promise: Promise<unknown>): Promise<AppError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AppError);
  return error as AppError;
}

describe('analysisModelTag', () => {
  it('joins both identities and uses "none" for a model that never loaded', () => {
    expect(analysisModelTag({ embedding: 'e', faces: null })).toBe('e|none');
  });
});

describe('HEIC primary decode alongside thumbnail analysis', () => {
  it.each([false, true])('releases both images when thumbnail failure is %s', async (fail) => {
    const item = photo({ format: 'heic' });
    const calls = newCalls();
    const factory = fakeServices(
      calls,
      fail
        ? {
            script: {
              metricsError: new Map([[item.id, new AppError('E_DECODE_FAILED', 'thumbnail')]]),
            },
          }
        : {},
    );
    const result = await run(
      [item, photo()],
      calls,
      {},
      {
        createServices: () => {
          const services = factory();
          const decoder = services.decoder;
          return {
            ...services,
            decoder: {
              ...decoder,
              async tier1(p, file, keep, signal) {
                const first = await decoder.tier1(p, file, keep, signal);
                if (p.id !== item.id) return first;
                return {
                  ...first,
                  source: 'heifThumb' as const,
                  decodePrimary: () => decoder.tier2(p, file, signal),
                };
              },
            },
          };
        },
      },
    );
    expect(calls.tier2.filter((id) => id === item.id)).toHaveLength(1);
    expect(result.itemErrors).toHaveLength(fail ? 1 : 0);
    expect(bitmaps.every((b) => b.closed)).toBe(true);
  });
});

describe('analyzeTrip', () => {
  it('skips face model startup for posters and tier-1-only photos and keeps cache hits', async () => {
    const items = [video(), screenshot()];
    const calls = newCalls();
    const first = await run(items, calls);
    expect(calls.disposed).not.toContain('faces');
    expect(first.stats).toEqual({ fromCache: 0, tier1: 2, tier2: 0 });
    expect(first.items.every((i) => i.features?.embedding != null)).toBe(true);
    const second = await run(items, newCalls());
    expect(second.stats.fromCache).toBe(2);
    expect(second.items).toEqual(first.items);
  });

  it('computes tier 1 and tier 2 of photos and tier 1 of video posters (prd 3.2.1–3.2.3)', async () => {
    const calls = newCalls();
    const items = [photo(), photo(), video()];

    const result = await run(items, calls);

    const [p1, , v] = result.items;
    expect(p1?.features).toMatchObject({ sharpness: 120, exposure: 0.6, faces: ONE_FACE });
    expect(p1?.features?.embedding).not.toBeNull();
    expect(v?.features).toMatchObject({ sharpness: null, faces: null });
    expect(v?.features?.embedding).not.toBeNull();
    expect(result.stats).toEqual({ fromCache: 0, tier1: 3, tier2: 2 });
    expect(calls.poster).toEqual([items[2]?.id]);
  });

  it('skips tier 2 for tier-1 junk when a PNG has no camera Make (prd 3.3.1, 3.2.2)', async () => {
    const calls = newCalls();
    const shot = screenshot();

    const result = await run([shot], calls);

    expect(calls.tier2).toEqual([]);
    expect(result.items[0]?.features?.sharpness).toBeNull();
    expect(result.stats.tier2).toBe(0);
  });

  it('reuses the 512 decode for tier 2 when tier 1 came from it (T8 keepTier2)', async () => {
    const calls = newCalls();
    const p = photo();

    await run([p], calls, { script: { from512: new Set([p.id]) } });

    expect(calls.tier2).toEqual([]);
  });

  it('closes every bitmap and disposes every service when the run succeeds (prd 3.13)', async () => {
    const calls = newCalls();
    const p = photo();

    await run([p, photo(), video()], calls, { script: { from512: new Set([p.id]) } });

    expect(bitmaps.length).toBeGreaterThan(0);
    expect(bitmaps.every((b) => b.closed)).toBe(true);
    expect([...calls.disposed].sort()).toEqual(['decoder', 'embedding', 'faces', 'metrics']);
  });

  it('serves every item from the cache and starts no service when the trip is re-opened (prd 3.9.1)', async () => {
    const items = [photo(), photo(), screenshot(), video()];
    await run(items, newCalls());
    const second = newCalls();

    const result = await run(items, second);

    expect(second.services).toBe(0);
    expect(result.stats).toEqual({ fromCache: 4, tier1: 0, tier2: 0 });
    expect(result.items[0]?.features?.faces).toEqual(ONE_FACE);
  });

  it('runs only tier 2 when the cache holds tier-1 features only', async () => {
    const p = photo();
    const cache = await openAnalysisCache({ modelTag: analysisModelTag(EXPECTED), dbName });
    const first = await run([p], newCalls());
    const tier1Only = { ...first.items[0]?.features, sharpness: null, faces: null };
    await cache.putFeatures([{ itemId: p.id, features: tier1Only as never }]);
    cache.close();
    const calls = newCalls();

    const result = await run([p], calls);

    expect(calls.tier1).toEqual([]);
    expect(calls.tier2).toEqual([p.id]);
    expect(calls.disposed).not.toContain('embedding');
    expect(result.items[0]?.features).toEqual(first.items[0]?.features);
    expect(result.stats).toEqual({ fromCache: 0, tier1: 0, tier2: 1 });
  });

  it('runs only tier 2 when the cached features lack sharpnessTileMax (prd 3.15.1)', async () => {
    const p = photo();
    const cache = await openAnalysisCache({ modelTag: analysisModelTag(EXPECTED), dbName });
    const first = await run([p], newCalls());
    const noTileMax = { ...first.items[0]?.features, sharpnessTileMax: null };
    await cache.putFeatures([{ itemId: p.id, features: noTileMax as never }]);
    cache.close();
    const calls = newCalls();

    const result = await run([p], calls);

    expect(calls.tier1).toEqual([]);
    expect(calls.tier2).toEqual([p.id]);
    expect(result.items[0]?.features?.sharpnessTileMax).toBe(300);
  });

  it('sets tone for tier-2 photos and null for tier-1 junk and videos (prd 3.20.1)', async () => {
    const items = [photo(), screenshot(), video()];

    const result = await run(items, newCalls());

    expect(result.items.map((i) => i.features?.tone)).toEqual([TONE, null, null]);
  });

  it('runs only tier 2 when a cached photo predates tone (prd 3.20.1)', async () => {
    const p = photo();
    const first = await run([p], newCalls());
    const { tone: _tone, ...old } = first.items[0]?.features ?? {};
    const cache = await openAnalysisCache({ modelTag: analysisModelTag(EXPECTED), dbName });
    await cache.putFeatures([{ itemId: p.id, features: old as never }]);
    cache.close();
    const calls = newCalls();

    const result = await run([p], calls);

    expect(calls.tier1).toEqual([]); // no tier-1 / embedding / zero-shot re-run
    expect(calls.tier2).toEqual([p.id]);
    expect(result.stats).toEqual({ fromCache: 0, tier1: 0, tier2: 1 });
    expect(result.items[0]?.features?.tone).toEqual(TONE);
    expect(result.items[0]?.features?.embedding).toEqual(first.items[0]?.features?.embedding);
  });

  it('serves junk and videos with a null tone from the cache without re-running tier 2 (prd 3.20.1)', async () => {
    const items = [screenshot(), video()];
    await run(items, newCalls());
    const calls = newCalls();

    const result = await run(items, calls);

    expect(calls.services).toBe(0);
    expect(result.stats).toEqual({ fromCache: 2, tier1: 0, tier2: 0 });
    expect(result.items.map((i) => i.features?.tone)).toEqual([null, null]);
  });

  it('excludes a photo as decode_failed and continues when it cannot be decoded (prd 3.2.4)', async () => {
    const bad = photo();
    const good = photo();
    const error = new AppError('E_DECODE_FAILED', 'broken');

    const result = await run([bad, good], newCalls(), {
      script: { tier1Error: new Map([[bad.id, error]]) },
    });

    expect(result.excluded).toEqual([{ itemId: bad.id, reason: 'decode_failed' }]);
    expect(result.itemErrors).toEqual([{ itemId: bad.id, error }]);
    expect(result.items[1]?.features).not.toBeNull();
  });

  it('excludes a photo whose metrics worker crashed with E_DECODE_FAILED (T12 crashError)', async () => {
    const bad = photo();

    const result = await run([bad, photo()], newCalls(), {
      script: { metricsError: new Map([[bad.id, new AppError('E_DECODE_FAILED', 'crashed')]]) },
    });

    expect(result.excluded).toEqual([{ itemId: bad.id, reason: 'decode_failed' }]);
  });

  it('reports an unexpected per-item failure as E_INTERNAL with the item id', async () => {
    const bad = photo();

    const result = await run([bad], newCalls(), {
      script: { tier1Error: new Map([[bad.id, new TypeError('bug')]]) },
    });

    expect(result.itemErrors[0]?.error.code).toBe('E_INTERNAL');
    expect(result.itemErrors[0]?.error.details?.itemId).toBe(bad.id);
    expect(result.excluded).toEqual([{ itemId: bad.id, reason: 'decode_failed' }]);
  });

  it('keeps a video without features when its codec is unsupported (prd 3.2.3)', async () => {
    const v = video();

    const result = await run([v], newCalls(), { script: { posterNull: new Set([v.id]) } });

    expect(result.items[0]?.features).toBeNull();
    expect(result.excluded).toEqual([]);
    expect(result.posterErrors).toEqual([]);
  });

  it('keeps a video and reports the poster error when the poster fails twice (prd 3.2.3, T8)', async () => {
    const v = video();
    const error = new AppError('E_DECODE_FAILED', 'poster failed');

    const result = await run([v], newCalls(), {
      script: { posterError: new Map([[v.id, error]]) },
    });

    expect(result.items[0]?.features).toBeNull();
    expect(result.excluded).toEqual([]);
    expect(result.posterErrors).toEqual([{ itemId: v.id, error }]);
  });

  it('caches a video without a poster so a re-run starts no service (prd 3.2.3, §5 re-open)', async () => {
    const v = video();
    const items = [photo(), v];
    const script = { posterNull: new Set([v.id]) };
    await run(items, newCalls(), { script });
    const second = newCalls();

    const result = await run(items, second, { script });

    expect(second.services).toBe(0);
    expect(result.stats).toEqual({ fromCache: 2, tier1: 0, tier2: 0 });
    expect(result.items[1]?.features).toBeNull();
  });

  it('retries a failed poster on a re-run without starting a model (transient failure, T2)', async () => {
    const failed = video();
    const items = [photo(), failed];
    const script = {
      posterError: new Map([[failed.id, new AppError('E_DECODE_FAILED', 'failed twice')]]),
    };
    await run(items, newCalls(), { script });
    const second = newCalls();
    let started = 0;

    const result = await run(items, second, {
      script,
      startEmbedding: () => {
        started += 1;
        return new Promise(() => undefined);
      },
    });

    expect(second.poster).toEqual([failed.id]);
    expect(started).toBe(0);
    expect(result.items[1]?.features).toBeNull();
  });

  it('starts no model client when only posterless videos need analysis', async () => {
    const calls = newCalls();
    const v = video();
    let started = 0;

    await run([v], calls, {
      script: { posterNull: new Set([v.id]) },
      startEmbedding: () => {
        started += 1;
        return new Promise(() => undefined);
      },
    });

    expect(started).toBe(0);
    expect(calls.disposed).toContain('metrics');
  });

  it('rejects with E_CANCELLED without waiting for a model load and disposes the late client', async () => {
    const calls = newCalls();
    const controller = new AbortController();
    let finishLoad: () => void = () => undefined;
    let lateDisposed = false;
    const late = new Promise<EmbeddingClient>((resolve) => {
      finishLoad = () =>
        resolve({
          status: 'ready',
          identity: EMBED_ID,
          warning: null,
          onDegraded: () => undefined,
          analyze: () => Promise.reject(new AppError('E_INTERNAL')),
          dispose: () => {
            lateDisposed = true;
          },
        });
    });
    const startEmbedding = (): Promise<EmbeddingClient> => {
      queueMicrotask(() => controller.abort()); // cancel while the model is loading
      return late;
    };

    const error = await rejection(
      run([photo()], calls, { startEmbedding }, { signal: controller.signal }),
    );
    finishLoad();
    await late;
    await Promise.resolve();

    expect(error.code).toBe('E_CANCELLED');
    expect(lateDisposed).toBe(true);
    expect(calls.disposed).toContain('metrics');
  });

  it('keeps the run error when a cache write fails (writes never mask errors)', async () => {
    const p = photo();
    const failing: AnalysisCache = {
      enabled: true,
      warnings: [],
      getFeatures: () => Promise.resolve(new Map()),
      putFeatures: () => Promise.reject(new Error('disk gone')),
      getPosterless: () => Promise.resolve(new Set()),
      putPosterless: () => Promise.resolve(),
      getOverrides: () => Promise.resolve(null),
      putOverrides: () => Promise.resolve(),
      close: () => undefined,
    };

    const result = await run(
      [p, photo()],
      newCalls(),
      {},
      {
        openCache: () => Promise.resolve(failing),
        updateEvery: 1,
      },
    );

    expect(result.items.every((i) => i.features !== null)).toBe(true);
  });

  it('rejects with E_OUT_OF_MEMORY and releases the services when a decode runs out of memory (prd §4)', async () => {
    const calls = newCalls();
    const p = photo();

    const error = await rejection(
      run([p, photo()], calls, {
        script: { tier1Error: new Map([[p.id, new AppError('E_OUT_OF_MEMORY', 'oom')]]) },
      }),
    );

    expect(error.code).toBe('E_OUT_OF_MEMORY');
    expect(calls.disposed).toContain('metrics');
    expect(bitmaps.every((b) => b.closed)).toBe(true);
  });

  it('rejects the run when the metrics pool failed (circuit breaker, T12)', async () => {
    const p = photo();
    const failed = new AppError('E_INTERNAL', 'pool failed', {
      details: { reason: 'pool_failed' },
    });

    const error = await rejection(
      run([p], newCalls(), { script: { metricsError: new Map([[p.id, failed]]) } }),
    );

    expect(error.details?.reason).toBe('pool_failed');
  });

  it('rejects with E_CANCELLED, closes bitmaps and terminates services when cancelled mid-run', async () => {
    const calls = newCalls();
    const items = Array.from({ length: 8 }, () => photo());
    const controller = new AbortController();

    const error = await rejection(
      run(
        items,
        calls,
        { size: 1 },
        {
          signal: controller.signal,
          onProgress: (p) => {
            if (p.done === 2) controller.abort();
          },
        },
      ),
    );

    expect(error.code).toBe('E_CANCELLED');
    expect(calls.tier1.length).toBeLessThan(items.length);
    expect([...calls.disposed].sort()).toEqual(['decoder', 'embedding', 'faces', 'metrics']);
    expect(bitmaps.every((b) => b.closed)).toBe(true);
  });

  it('rejects with E_CANCELLED without opening services when the signal is already aborted', async () => {
    const calls = newCalls();
    const controller = new AbortController();
    controller.abort();

    const error = await rejection(run([photo()], calls, {}, { signal: controller.signal }));

    expect(error.code).toBe('E_CANCELLED');
    expect(calls.services).toBe(0);
  });

  it('reports progress up to the total and publishes partial results every N items', async () => {
    const items = Array.from({ length: 5 }, () => photo());
    const progress: AnalysisProgress[] = [];
    const partial: number[] = [];

    await run(
      items,
      newCalls(),
      {},
      {
        updateEvery: 2,
        onProgress: (p) => progress.push(p),
        onItems: (all) => partial.push(all.filter((i) => i.features !== null).length),
      },
    );

    expect(progress[0]).toEqual({ done: 0, total: 5, fromCache: 0 });
    expect(progress.at(-1)).toEqual({ done: 5, total: 5, fromCache: 0 });
    expect(partial).toEqual([2, 4]);
  });
});

describe('analyzeTrip with degraded models (prd 3.2.6)', () => {
  it('warns E_MODEL_LOAD_FAILED and continues with null ML features when the embedding model fails to load', async () => {
    const warnings: AppError[] = [];

    const result = await run(
      [photo()],
      newCalls(),
      { embedding: { identity: null } },
      {
        onWarning: (w) => warnings.push(w),
      },
    );

    expect(warnings.map((w) => w.code)).toEqual(['E_MODEL_LOAD_FAILED']);
    expect(result.warnings).toEqual(warnings);
    expect(result.items[0]?.features?.embedding).toBeNull();
    expect(result.items[0]?.features?.dHash).toBeTypeOf('bigint');
  });

  it('serves a degraded trip from the cache under the "none" tag on the next degraded run', async () => {
    const items = [photo(), photo()];
    const degraded = { embedding: { identity: null }, faces: { identity: null } };
    await run(items, newCalls(), degraded);

    const result = await run(items, newCalls(), degraded);

    expect(result.stats).toEqual({ fromCache: 2, tier1: 0, tier2: 0 });
  });

  it('does not cache null ML features produced after a mid-run embedding degrade (T13)', async () => {
    const items = [photo(), photo(), photo()];
    await run(items, newCalls(), { size: 1, embedding: { identity: EMBED_ID, degradeAfter: 1 } });
    const calls = newCalls();

    const result = await run(items, calls);

    expect(calls.tier1).toEqual([items[1]?.id, items[2]?.id]);
    expect(result.stats.fromCache).toBe(1);
  });

  it('caches tier-2 metrics incl. sharpnessTileMax as not run when faces were null (T14, prd 3.15.1)', async () => {
    const items = [photo(), photo()];
    await run(items, newCalls(), { size: 1, faces: { identity: FACES_ID, degradeAfter: 1 } });
    const cache = await openAnalysisCache({ modelTag: analysisModelTag(EXPECTED), dbName });

    const stored = (await cache.getFeatures([items[1]?.id ?? ''])).get(items[1]?.id ?? '');
    cache.close();

    expect(stored).toMatchObject({
      sharpness: null,
      sharpnessTileMax: null,
      faces: null,
      tone: null, // prd 3.20.1: tone is a tier-2 field too
    });
    expect(stored?.dHash).toBeTypeOf('bigint');
  });

  it('re-runs only tier 2 when faces were null under a real face identity (T14)', async () => {
    const items = [photo(), photo()];
    await run(items, newCalls(), { size: 1, faces: { identity: FACES_ID, degradeAfter: 1 } });
    const calls = newCalls();

    const result = await run(items, calls);

    expect(calls.tier1).toEqual([]);
    expect(calls.tier2).toEqual([items[1]?.id]);
    expect(result.items[1]?.features?.faces).toEqual(ONE_FACE);
  });

  it('surfaces an E_STORAGE_QUOTA warning and still analyzes when the cache is unavailable (prd 3.9.3)', async () => {
    const quota = new AppError('E_STORAGE_QUOTA', 'quota', { details: { reason: 'quota' } });
    const disabled: AnalysisCache = {
      enabled: false,
      warnings: [quota],
      getFeatures: () => Promise.resolve(new Map()),
      putFeatures: () => Promise.resolve(),
      getPosterless: () => Promise.resolve(new Set()),
      putPosterless: () => Promise.resolve(),
      getOverrides: () => Promise.resolve(null),
      putOverrides: () => Promise.resolve(),
      close: () => undefined,
    };

    const result = await run(
      [photo()],
      newCalls(),
      {},
      {
        openCache: () => Promise.resolve(disabled),
      },
    );

    expect(result.warnings).toEqual([quota]);
    expect(result.items[0]?.features).not.toBeNull();
  });
});

describe('analyzeTrip decode runtime (decode worker)', () => {
  /** The fake decoder plus a decode-worker-like `flush` / `backendKind` (prd 3.25.1). */
  function withWorkerStats(calls: Calls, flush: () => Promise<void>) {
    const concurrency = {
      initial: 2,
      current: 2,
      trials: 0,
      normalMs: 0,
      limitedMs: 0,
      singleFiles: 0,
      singleMs: 0,
      parallelFiles: 0,
      parallelMs: 0,
    };
    const createServices = (): AnalysisServices => {
      const services = fakeServices(calls)();
      return {
        ...services,
        decoder: {
          ...services.decoder,
          concurrency,
          flush: () =>
            flush()
              .then(() => (concurrency.current = 1))
              .then(() => undefined),
          backendKind: () => 'worker',
        },
      };
    };
    return { concurrency, createServices };
  }

  it('records the decode backend and the stats after flush() in the runtime', async () => {
    // prd 3.25.1.3 (final stats complete) + 3.25.1.5 (decode backend in the report)
    const calls = newCalls();
    const { createServices } = withWorkerStats(calls, () => Promise.resolve());

    const result = await run([photo(), photo()], calls, {}, { createServices });

    expect(result.runtime.decodeBackend).toBe('worker');
    expect(result.runtime.concurrency?.current).toBe(1);
  });

  it('finishes the run when flush() rejects', async () => {
    // prd 3.25.1.3: the stats wait is bounded and never fails the run
    const calls = newCalls();
    const { createServices } = withWorkerStats(calls, () =>
      Promise.reject(new AppError('E_INTERNAL', 'worker gone')),
    );

    const result = await run([photo()], calls, {}, { createServices });

    expect(result.items[0]?.features).not.toBeNull();
    expect(result.runtime.decodeBackend).toBe('worker');
    expect(result.runtime.concurrency?.current).toBe(2);
    expect(calls.disposed).toContain('decoder');
  });
});
