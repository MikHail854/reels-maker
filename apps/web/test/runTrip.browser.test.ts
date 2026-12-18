/**
 * Integration of the trip pipeline on a generated ≈ 40-file trip (T19): real ingest (media-web),
 * real decode and metrics workers, real IndexedDB cache, real geo dataset. The ML models are
 * replaced by degraded clients (`E_MODEL_LOAD_FAILED` → dHash-only mode, prd 3.2.6) so the test
 * needs no model files.
 */
import {
  type AnalysisServices,
  createAnalysisDecoder,
  createMetricsPool,
  type EmbeddingClient,
  type FacesClient,
  metricsService,
  NO_ML_FEATURES,
  openAnalysisCache,
} from '@trip-pack/analysis-web';
import { AppError, safeParseTripPlan } from '@trip-pack/core';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { rebuild } from '../src/pipeline/rebuild';
import { type TripProgress, runTrip } from '../src/pipeline/runTrip';
import { loadShippedGeo, type RunTripDeps } from '../src/pipeline/services';
import { buildFixtureTrip, type FixtureTrip } from './fixtureTrip';

function loadFailed(asset: string): AppError {
  return new AppError('E_MODEL_LOAD_FAILED', `${asset} unavailable (test)`, {
    details: { asset, reason: 'fetch' },
  });
}

function degradedEmbedding(): EmbeddingClient {
  const warning = loadFailed('embedding');
  return {
    status: 'degraded',
    identity: null,
    warning,
    onDegraded: (listener) => listener(warning),
    analyze: (input) => {
      if (input instanceof ImageBitmap) input.close();
      return Promise.resolve(NO_ML_FEATURES);
    },
    dispose: () => undefined,
  };
}

function degradedFaces(): FacesClient {
  const warning = loadFailed('faces');
  return {
    status: 'degraded',
    identity: null,
    warning,
    onDegraded: (listener) => listener(warning),
    analyze: (input) => {
      if (input instanceof ImageBitmap) input.close();
      return Promise.resolve(null);
    },
    dispose: () => undefined,
  };
}

/** Records the workers created during a test (to assert they are terminated). */
const workers: { created: Worker[]; terminated: Set<Worker> } = {
  created: [],
  terminated: new Set(),
};
const NativeWorker = globalThis.Worker;

class RecordingWorker extends NativeWorker {
  constructor(url: string | URL, options?: WorkerOptions) {
    super(url, options);
    workers.created.push(this);
  }
  override terminate(): void {
    workers.terminated.add(this);
    super.terminate();
  }
}

/** Bitmaps handed out by the decoder (closed / transferred ones have width 0). */
let bitmaps: ImageBitmap[] = [];
let servicesCreated = 0;

function testServices(): AnalysisServices {
  servicesCreated += 1;
  const decoder = createAnalysisDecoder({ heicNative: false });
  const keep = <T extends ImageBitmap | null>(b: T): T => {
    if (b !== null) bitmaps.push(b);
    return b;
  };
  return {
    decoder: {
      tier1: async (...args) => {
        const r = await decoder.tier1(...args);
        keep(r.bitmap);
        keep(r.tier2);
        return r;
      },
      tier2: async (...args) => keep(await decoder.tier2(...args)),
      poster: async (...args) => keep(await decoder.poster(...args)),
      clone: async (b) => keep(await decoder.clone(b)),
      dispose: () => decoder.dispose(),
    },
    metrics: metricsService(
      createMetricsPool({
        size: 2,
        crashError: () => new AppError('E_DECODE_FAILED', 'metrics worker crashed'),
      }),
    ),
    startEmbedding: () => Promise.resolve(degradedEmbedding()),
    startFaces: () => Promise.resolve(degradedFaces()),
  };
}

let dbName = '';
let dbCounter = 0;

function deps(): RunTripDeps {
  return {
    createServices: testServices,
    expected: { embedding: null, faces: null },
    openCache: (modelTag, onWarning) => openAnalysisCache({ modelTag, dbName, onWarning }),
    loadGeo: loadShippedGeo,
    offsetResolver: () => 180,
    persistStorage: () => Promise.resolve(),
  };
}

const SETTINGS = { carouselSize: 5, look: 'natural', seed: 7, dateRange: null } as const;

let trip: FixtureTrip;

beforeAll(async () => {
  trip = await buildFixtureTrip();
}, 60_000);

beforeEach(() => {
  dbCounter += 1;
  dbName = `run-trip-test-${String(Date.now())}-${String(dbCounter)}`;
  bitmaps = [];
  servicesCreated = 0;
  workers.created = [];
  workers.terminated = new Set();
  globalThis.Worker = RecordingWorker;
});

afterEach(() => {
  globalThis.Worker = NativeWorker;
});

function reasons(
  excluded: ReadonlyArray<{ itemId: string; reason: string }>,
  ids: ReadonlyArray<string>,
) {
  const byId = new Map(excluded.map((e) => [e.itemId, e.reason]));
  return ids.map((id) => byId.get(id) ?? 'kept');
}

describe('runTrip (fixture trip, browser)', () => {
  it('leaves videos out of the plan when acceptVideo is false', async () => {
    // prd 3.1.2: photo-only release (FEATURES.video off)
    const session = await runTrip({
      picked: trip.picked,
      settings: SETTINGS,
      deps: deps(),
      acceptVideo: false,
    });

    expect(session.applied.plan.chapters.flatMap((c) => c.videoIds)).toEqual([]);
    expect(session.timings?.tasks.poster).toBeUndefined();
    expect(session.ingest.skippedOtherCount).toBeGreaterThanOrEqual(trip.videos.length);
  }, 120_000);

  it('builds a schema-valid plan with chapters, a summary and every exclusion reason', async () => {
    const drafts: number[] = [];

    const session = await runTrip({
      picked: trip.picked,
      settings: SETTINGS,
      deps: deps(),
      draftEvery: 10,
      onDraft: (d) => drafts.push(d.analyzed),
      acceptVideo: true, // the video path stays tested while FEATURES.video is off
    });

    expect(safeParseTripPlan(session.plan).ok).toBe(true);
    expect(session.timings?.tasks.clip?.calls).toBe(session.stats.tier1);
    expect(session.timings?.tasks.faces?.calls).toBe(session.stats.tier2);
    expect(session.timings?.tasks.poster?.calls).toBe(trip.videos.length);
    expect(session.timings?.totalMs).toBeGreaterThan(0);
    expect(safeParseTripPlan(session.applied.plan).ok).toBe(true);
    const { plan } = session.applied;
    expect(plan.chapters.filter((c) => c.carousel !== null).length).toBeGreaterThanOrEqual(2);
    expect(plan.summary).not.toBeNull();
    expect(plan.chapters.flatMap((c) => c.videoIds).sort()).toEqual([...trip.videos].sort());
    expect(reasons(plan.excluded, [trip.exactCopy, trip.unreadable, trip.dark])).toEqual([
      'exact_duplicate', // prd 3.1.4
      'decode_failed', // prd 3.1, 3.2.4
      'accidental', // prd 3.3.3 (black frame: exposure and colorfulness ~0)
    ]);
    expect(reasons(plan.excluded, trip.screenshots)).toEqual(['screenshot', 'screenshot']); // prd 3.3.1
    expect(reasons(plan.excluded, trip.burst).filter((r) => r === 'near_duplicate')).toHaveLength(
      2,
    ); // prd 3.4
    expect(reasons(plan.excluded, [trip.blurred])).toEqual(['blurry']); // prd 3.3.5
    expect(plan.undated).toContain(trip.undated); // prd 2.3 (no EXIF → File.lastModified)
    expect(plan.undated).not.toContain(trip.unreadable); // ingest exclusions are not listed
    expect(session.warnings.map((w) => w.code).sort()).toEqual([
      'E_MODEL_LOAD_FAILED',
      'E_MODEL_LOAD_FAILED',
    ]);
    expect(drafts[0]).toBe(0); // first draft right after ingest, before any feature
    expect(drafts.length).toBeGreaterThan(2);
  }, 120_000);

  it('uses the cache only when the same trip is run again (prd 3.9.1)', async () => {
    const first = await runTrip({ picked: trip.picked, settings: SETTINGS, deps: deps() });
    servicesCreated = 0;

    let drafts = 0;
    const second = await runTrip({
      picked: trip.picked,
      settings: SETTINGS,
      deps: deps(),
      onDraft: () => {
        drafts++;
      },
    });

    expect(drafts).toBe(0);
    expect(second.timings?.tasks.cacheRead?.calls).toBe(1);
    expect(second.timings?.tasks.loadClip).toBeUndefined();
    expect(second.timings?.tasks.loadFaces).toBeUndefined();
    expect(servicesCreated).toBe(0); // no worker, no decode
    expect(second.stats.tier1 + second.stats.tier2).toBe(0);
    expect(second.stats.fromCache).toBe(first.stats.tier1);
    expect(second.plan).toEqual(first.plan); // prd §5 determinism
  }, 120_000);

  it('runs analysis before geo is ready and cancels without waiting for it', async () => {
    const controller = new AbortController();
    let release = (): void => {};
    const geo = new Promise<null>((resolve) => {
      release = () => resolve(null);
    });
    try {
      const pending = runTrip({
        picked: trip.picked,
        settings: SETTINGS,
        deps: { ...deps(), loadGeo: () => geo },
        signal: controller.signal,
        onProgress(p) {
          if (p.stage === 'analysis' && p.done === p.total)
            setTimeout(() => controller.abort(), 20);
        },
      });
      await expect(pending).rejects.toMatchObject({ code: 'E_CANCELLED' });
      expect(servicesCreated).toBe(1);
    } finally {
      release();
    }
  }, 15000);

  it('rejects with E_CANCELLED and releases workers and bitmaps when cancelled mid-analysis (prd 3.13)', async () => {
    const controller = new AbortController();
    const onProgress = (p: TripProgress): void => {
      if (p.stage === 'analysis' && p.done >= 3) controller.abort();
    };

    const error: unknown = await runTrip({
      picked: trip.picked,
      settings: SETTINGS,
      deps: deps(),
      signal: controller.signal,
      onProgress,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('E_CANCELLED');
    expect(workers.created.length).toBeGreaterThan(0);
    expect(workers.created.every((w) => workers.terminated.has(w))).toBe(true);
    expect(bitmaps.length).toBeGreaterThan(0);
    expect(bitmaps.every((b) => b.width === 0)).toBe(true); // closed or transferred
  }, 120_000);

  it('rebuilds with a new carousel size without analysis (prd 3.9.4)', async () => {
    const session = await runTrip({ picked: trip.picked, settings: SETTINGS, deps: deps() });
    servicesCreated = 0;

    const result = rebuild(session, { carouselSize: 3 });

    expect(result.kind).toBe('rebuilt');
    if (result.kind !== 'rebuilt') return;
    expect(servicesCreated).toBe(0);
    const sizes = result.session.applied.plan.chapters.flatMap((c) =>
      c.carousel === null ? [] : [c.carousel.slides.length],
    );
    expect(Math.max(...sizes)).toBe(3);
  }, 120_000);
});

/** Fake `PerformanceObserver` with `longtask` support; counts observers and disconnects. */
class FakeLongTaskObserver {
  static readonly supportedEntryTypes = ['longtask'];
  static readonly instances: FakeLongTaskObserver[] = [];
  observed: string[] = [];
  disconnects = 0;
  constructor(readonly callback: (list: { getEntries(): PerformanceEntry[] }) => void) {
    FakeLongTaskObserver.instances.push(this);
  }
  observe(options: { type: string }): void {
    this.observed.push(options.type);
  }
  disconnect(): void {
    this.disconnects += 1;
  }
  takeRecords(): PerformanceEntry[] {
    return [];
  }
}

describe('runTrip main-thread load (prd 3.25.3)', () => {
  const NativeObserver = globalThis.PerformanceObserver;

  beforeEach(() => {
    FakeLongTaskObserver.instances.length = 0;
    globalThis.PerformanceObserver = FakeLongTaskObserver as unknown as typeof PerformanceObserver;
  });

  afterEach(() => {
    globalThis.PerformanceObserver = NativeObserver;
  });

  function observers(): Array<{ observed: string[]; disconnects: number }> {
    return FakeLongTaskObserver.instances.map((o) => ({
      observed: o.observed,
      disconnects: o.disconnects,
    }));
  }

  it('reports supported long-task counters after a normal analysis', async () => {
    // prd 3.25.3
    const session = await runTrip({ picked: trip.picked, settings: SETTINGS, deps: deps() });

    expect(session.timings?.mainThread).toEqual({
      supported: true,
      count: 0,
      totalMs: 0,
      maxMs: 0,
    });
    expect(observers()).toEqual([{ observed: ['longtask'], disconnects: 1 }]);
  }, 120_000);

  it('disconnects the observer once when the analysis is cancelled', async () => {
    // prd 3.25.3: stopped on every outcome
    const controller = new AbortController();

    const error = await runTrip({
      picked: trip.picked,
      settings: SETTINGS,
      deps: deps(),
      signal: controller.signal,
      onProgress: (p) => {
        if (p.stage === 'analysis' && p.done >= 3) controller.abort();
      },
    }).catch((e: unknown) => e);

    expect((error as AppError).code).toBe('E_CANCELLED');
    expect(observers()).toEqual([{ observed: ['longtask'], disconnects: 1 }]);
  }, 120_000);

  it('disconnects the observer once when the analysis fails', async () => {
    // prd 3.25.3
    const failing: RunTripDeps = {
      ...deps(),
      createServices: () => {
        throw new AppError('E_OUT_OF_MEMORY', 'test');
      },
    };

    const error = await runTrip({ picked: trip.picked, settings: SETTINGS, deps: failing }).catch(
      (e: unknown) => e,
    );

    expect((error as AppError).code).toBe('E_OUT_OF_MEMORY');
    expect(observers()).toEqual([{ observed: ['longtask'], disconnects: 1 }]);
  }, 120_000);
});
