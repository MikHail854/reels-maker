/**
 * Trip analysis orchestration (prd 3.2, 3.9, 3.13): cache read → tier 1 (all photos + one poster
 * per video) → early junk → tier 2 (512 px) → cache write, with progress, partial results and
 * cancellation.
 *
 * - **Tier 1** (prd 3.2.1): dHash + hist (metrics pool) and embedding / zero-shot / aesthetic
 *   (embedding worker) of the tier-1 image; the bitmap is cloned so each consumer owns one.
 * - **Early junk** (prd 3.3): rule 1 (`screenshot`, {@link tier1Junk}) needs no pixels, so a
 *   screenshot never gets tier 2. Document suspects (prd 3.3.6) stay kept photos (the user may clear
 *   them, and a rebuild never re-analyzes, prd 3.9.4), so they get tier 2 like every survivor.
 *   Near-duplicate losers are group members, which prd 3.2.2 includes in tier 2: hence tier 2 runs
 *   for every photo except tier-1 junk, and near-duplicate grouping itself runs in core
 *   (`buildPlan`) on the final, tier-2 quality (T17 note).
 * - **Tier 2** (prd 3.2.2) runs right after tier 1 of the same photo, reusing the 512 decode
 *   when tier 1 came from it (`keepTier2`, T8 note); the bitmap is cloned for the face pool (T14).
 * - **Videos** (prd 3.2.3): poster → tier-1 features. Codec unsupported or a poster that failed
 *   twice → the video is kept with `features = null` (`embedding = null`), never excluded.
 * - **Per-item failures** (`E_DECODE_FAILED`, unexpected `E_INTERNAL`) exclude the photo
 *   `decode_failed` and the run continues (prd 3.2.4). `E_OUT_OF_MEMORY` (prd §4: blocking) and a
 *   failed worker pool (circuit breaker) abort the run.
 * - **Cache** (prd 3.9, T9/T13/T14 notes): key `[ANALYSIS_VERSION, modelTag, itemId]` with
 *   `modelTag = "<embedding identity>|<faces identity>"` (`none` for a model that never loaded).
 *   The cache is read with the *expected* identities before any model loads, so a fully cached
 *   trip starts no worker at all. Never cached: ML-null features under a real embedding identity
 *   (produced after a mid-run degrade) and `faces = null` under a real face identity (tier-2
 *   fields are dropped, so the next run re-runs tier 2). A cached photo without tier 2 — or without
 *   `tone`, cached before prd 3.20.1 — re-runs only tier 2. Writes stop on cancel (`putFeatures` takes no signal).
 * - **Resources** (prd 3.13): every bitmap has one owner. Cancellation and failures dispose all
 *   workers. On success only the embedding worker may move to a bounded desktop standby slot.
 */
import {
  ANALYSIS_VERSION,
  AppError,
  type ExcludedItem,
  excludeReasonForError,
  type ItemFeatures,
  type MediaItem,
  type PhotoItem,
  tier1Junk,
  toAppError,
  type VideoItem,
} from '@trip-pack/core';
import type { ItemError } from '@trip-pack/media-web';

import type { AnalysisDecoder, DecodeBackendKind } from './analysisDecoder';
import { type AnalysisCache, openAnalysisCache } from './cache';
import type { EmbeddingClient } from './embedClient';
import type { FacesClient } from './facesClient';
import type { WorkerPool } from './pool';
import type { Tier1Metrics, Tier2Metrics } from './metrics';

/** Partial results are published after this many finished items (progressive plan, planning §2.8). */
export const ANALYSIS_UPDATE_EVERY = 100;
/** Analyzed items are written to the cache in groups of this size (resume after a crash/cancel). */
export const ANALYSIS_CACHE_FLUSH_EVERY = 50;
/** `modelTag` part of a model that never loaded (degraded from the start, prd 3.2.6). */
export const NO_MODEL_TAG = 'none';

/** Model identities that make up the cache `modelTag`; null = model unavailable. */
export type ModelIdentities = {
  readonly embedding: string | null;
  readonly faces: string | null;
};

/** Cache `modelTag` of the given identities (planning §3: model, variant, EP, heads). */
export function analysisModelTag(ids: ModelIdentities): string {
  return `${ids.embedding ?? NO_MODEL_TAG}|${ids.faces ?? NO_MODEL_TAG}`;
}

/** Classic metrics of decoded images (the metrics worker pool, see `createAnalysisServices`). */
export type MetricsService = {
  /** Max analyses in flight (pool size); bounds the items analyzed concurrently. */
  readonly size: number;
  readonly activity?: WorkerPool<unknown>['activity'];
  warmup?(count: number): void;
  /** dHash + hist (prd 3.2.1). Takes ownership of `bitmap`. */
  tier1(bitmap: ImageBitmap, signal: AbortSignal): Promise<Tier1Metrics>;
  /** Sharpness, exposure, colorfulness, tone (prd 3.2.2, 3.20.1). Takes ownership of `bitmap`. */
  tier2(bitmap: ImageBitmap, signal: AbortSignal): Promise<Tier2Metrics>;
  /** Terminates the workers. Idempotent. */
  dispose(): void;
};

/** Per-run analysis services; created by {@link AnalyzeTripOptions.createServices}. */
export type AnalysisServices = {
  readonly decoder: AnalysisDecoder;
  /**
   * Metrics workers: a crash is that photo's `E_DECODE_FAILED` (T12 note); a failed pool rejects
   * with `E_INTERNAL` `details.reason = 'pool_failed'` (fatal).
   */
  readonly metrics: MetricsService;
  /** Starts the embedding worker (never rejects; degraded client on failure). */
  readonly startEmbedding: () => Promise<EmbeddingClient>;
  /** Accept an idle worker after successful runs only. A false result leaves disposal to us. */
  readonly retainEmbedding?: (client: EmbeddingClient) => boolean;
  /** Starts the face pool; rejects only with `E_CANCELLED`. */
  readonly startFaces: (signal: AbortSignal, photoCount?: number) => Promise<FacesClient>;
};

/** Progress of {@link analyzeTrip}: finished items (cached, analyzed or failed) of `total`. */
export type AnalysisProgress = {
  readonly done: number;
  readonly total: number;
  /** Items served from the cache without any analysis. */
  readonly fromCache: number;
};

/** Options of {@link analyzeTrip}. */
export type AnalyzeTripOptions = {
  /** Analysable items (not excluded by ingest), any order; ids unique. */
  readonly items: ReadonlyArray<MediaItem>;
  /** Original file of every item (ingest `files`). Read-only. */
  readonly files: ReadonlyMap<string, File>;
  /** Creates the services of this run; they are disposed when the run ends. */
  readonly createServices: () => AnalysisServices;
  /** Identities the models report once loaded (`expectedEmbeddingIdentity`, `faceModelIdentity`). */
  readonly expected: ModelIdentities;
  /**
   * Opens the cache for a `modelTag`, reporting later degradations to `onWarning`; default
   * {@link openAnalysisCache} on the default database.
   */
  readonly openCache?: (
    modelTag: string,
    onWarning: (warning: AppError) => void,
  ) => Promise<AnalysisCache>;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: AnalysisProgress) => void;
  /**
   * Partial results every {@link updateEvery} items: every item (features filled so far) and the
   * items excluded by the analysis so far (`decode_failed`, prd 3.2.4).
   */
  readonly onItems?: (
    items: ReadonlyArray<MediaItem>,
    excluded: ReadonlyArray<ExcludedItem>,
  ) => void;
  readonly updateEvery?: number;
  /** Called once per warning (`E_MODEL_LOAD_FAILED`, `E_STORAGE_QUOTA`) when it happens. */
  readonly onWarning?: (warning: AppError) => void;
};

/** What a run did (tests, diagnostics, "second run uses cache only"). */
export type AnalysisStats = {
  /** Items whose features came completely from the cache. */
  readonly fromCache: number;
  /** Tier-1 analyses (photos and video posters). */
  readonly tier1: number;
  /** Tier-2 analyses (photos). */
  readonly tier2: number;
};

type AnalysisTask =
  | 'cacheRead'
  | 'loadClip'
  | 'loadFaces'
  | 'clip'
  | 'faces'
  | 'metrics1'
  | 'metrics2'
  | 'poster'
  | PhotoItem['format'];

/** Per-task latency includes queuing. Concurrent tasks overlap, so totals are not wall time. */
export type AnalysisTimings = Partial<
  Record<AnalysisTask, { calls: number; totalMs: number; maxMs: number }>
>;

export type AnalysisRuntime = {
  readonly concurrency?: AnalysisDecoder['concurrency'];
  readonly clipThreads: number;
  readonly clip?: EmbeddingClient['activity'];
  readonly metrics?: MetricsService['activity'];
  readonly faces?: FacesClient['activity'];
  readonly heicPaths: AnalysisDecoder['heicPaths'];
  readonly hevcQueue?: AnalysisDecoder['hevcQueue'];
  readonly posterStats?: AnalysisDecoder['posterStats'];
  /** Decode worker or main thread (prd 3.25.1.5). */
  readonly decodeBackend?: DecodeBackendKind | undefined;
};

/** Result of {@link analyzeTrip}. */
export type AnalyzeTripResult = {
  /** The input items in input order, `features` filled (null: decode failed / no poster). */
  readonly items: ReadonlyArray<MediaItem>;
  /** Photos excluded by analysis (`decode_failed`, prd 3.2.4). */
  readonly excluded: ReadonlyArray<ExcludedItem>;
  /**
   * Errors of the excluded photos. `E_INTERNAL` ones are not logged here: the app logs them once
   * with an error id (reels-conventions §3).
   */
  readonly itemErrors: ReadonlyArray<ItemError>;
  /**
   * Videos kept without features because their poster failed (`E_DECODE_FAILED` after the retry,
   * prd 3.2.3) or an unexpected error hit them (`E_INTERNAL`, not logged here either).
   */
  readonly posterErrors: ReadonlyArray<ItemError>;
  /** `E_MODEL_LOAD_FAILED` (embedding / faces) and `E_STORAGE_QUOTA` warnings (prd §4). */
  readonly warnings: ReadonlyArray<AppError>;
  readonly stats: AnalysisStats;
  readonly timings: AnalysisTimings;
  readonly pixelCacheHits: number;
  readonly runtime: AnalysisRuntime;
};

/** True when the item needs tier 2 at all: a photo that is not tier-1 junk (prd 3.2.2, 3.3.1). */
function needsTier2(item: MediaItem): item is PhotoItem {
  return item.kind === 'photo' && tier1Junk(item) === null;
}

type Work = 'none' | 'tier1' | 'tier2';

/**
 * Work left for an item given its cached features. Tier 2 counts as done when `sharpness`,
 * `sharpnessTileMax` and `tone` are set (the metrics always produce all three, prd 3.15.1,
 * 3.20.1: a record cached before `tone` existed re-runs only tier 2) and, under a real face
 * identity, `faces` is set too. Items that never get tier 2 (tier-1 junk, videos) are done after
 * tier 1, so their `tone = null` never triggers a re-run.
 */
function workFor(item: MediaItem, cached: ItemFeatures | undefined, ids: ModelIdentities): Work {
  if (cached === undefined) return 'tier1';
  if (!needsTier2(item)) return 'none';
  if (cached.sharpness === null || cached.sharpnessTileMax === null) return 'tier2';
  if (cached.tone === undefined || cached.tone === null) return 'tier2';
  return ids.faces !== null && cached.faces === null ? 'tier2' : 'none';
}

/** The record to cache for `features`, or null when it must not be cached (see module doc). */
function cacheRecord(features: ItemFeatures, ids: ModelIdentities): ItemFeatures | null {
  if (ids.embedding !== null && features.embedding === null) return null;
  if (ids.faces !== null && features.sharpness !== null && features.faces === null) {
    return {
      ...features,
      sharpness: null,
      sharpnessTileMax: null,
      exposure: null,
      colorfulness: null,
      faces: null,
      tone: null,
    };
  }
  return features;
}

function isFatal(error: AppError): boolean {
  return (
    error.code === 'E_CANCELLED' ||
    error.code === 'E_OUT_OF_MEMORY' ||
    (error.code === 'E_INTERNAL' && error.details?.reason === 'pool_failed')
  );
}

/**
 * Buffered, ordered cache writes; stops on cancel. The write chain never rejects (the cache
 * degrades itself), so draining it can never mask the run's own error.
 */
class CacheWriter {
  private pending: Array<{ itemId: string; features: ItemFeatures }> = [];
  private posterless: string[] = [];
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private cache: AnalysisCache,
    private ids: ModelIdentities,
    private readonly signal: AbortSignal,
  ) {}

  add(itemId: string, features: ItemFeatures): void {
    const record = cacheRecord(features, this.ids);
    if (record !== null) this.pending.push({ itemId, features: record });
    this.flushIfFull();
  }

  /** Marks a video kept without a poster (prd 3.2.3) so re-runs do not retry it. */
  addPosterless(itemId: string): void {
    this.posterless.push(itemId);
    this.flushIfFull();
  }

  /** Writes what is pending to the current cache, then targets `cache` (model tag switch). */
  switchTo(cache: AnalysisCache, ids: ModelIdentities): void {
    this.flush();
    this.cache = cache;
    this.ids = ids;
  }

  flush(): void {
    if (this.signal.aborted) return;
    if (this.pending.length === 0 && this.posterless.length === 0) return;
    const { cache } = this;
    const batch = this.pending;
    const markers = this.posterless;
    this.pending = [];
    this.posterless = [];
    this.chain = this.chain
      .then(async () => {
        await cache.putFeatures(batch);
        await cache.putPosterless(markers);
      })
      .catch(() => undefined);
  }

  /** Waits for writes in flight (they cannot be aborted). */
  drain(): Promise<void> {
    return this.chain;
  }

  private flushIfFull(): void {
    if (this.pending.length + this.posterless.length >= ANALYSIS_CACHE_FLUSH_EVERY) this.flush();
  }
}

/** Mutable state of one run. */
class Run {
  readonly features = new Map<string, ItemFeatures>();
  readonly excluded: ExcludedItem[] = [];
  readonly itemErrors: ItemError[] = [];
  readonly posterErrors: ItemError[] = [];
  readonly warnings: AppError[] = [];
  readonly stats = { fromCache: 0, tier1: 0, tier2: 0 };
  readonly timings: AnalysisTimings = {};
  pixelCacheHits = 0;
  runtime: AnalysisRuntime = { clipThreads: 0, heicPaths: undefined };

  async measure<T>(task: AnalysisTask, work: () => Promise<T>): Promise<T> {
    const start = performance.now();
    try {
      return await work();
    } finally {
      const ms = performance.now() - start;
      const entry = (this.timings[task] ??= { calls: 0, totalMs: 0, maxMs: 0 });
      entry.calls++;
      entry.totalMs += ms;
      entry.maxMs = Math.max(entry.maxMs, ms);
    }
  }
  done = 0;
  private sinceUpdate = 0;

  constructor(private readonly options: AnalyzeTripOptions) {}

  warn = (warning: AppError): void => {
    if (this.warnings.includes(warning)) return;
    this.warnings.push(warning);
    this.options.onWarning?.(warning);
  };

  items(): MediaItem[] {
    return this.options.items.map((item) => {
      const features = this.features.get(item.id);
      return features === undefined ? item : { ...item, features };
    });
  }

  progress(): void {
    const { length: total } = this.options.items;
    this.options.onProgress?.({ done: this.done, total, fromCache: this.stats.fromCache });
  }

  /** Counts a finished item; publishes progress and, every N items, partial results. */
  finished(): void {
    this.done += 1;
    this.progress();
    this.sinceUpdate += 1;
    if (this.sinceUpdate >= (this.options.updateEvery ?? ANALYSIS_UPDATE_EVERY)) {
      this.sinceUpdate = 0;
      this.options.onItems?.(this.items(), [...this.excluded]);
    }
  }

  /** Records a per-photo failure: excluded `decode_failed` (prd 3.2.4), run continues. */
  failPhoto(item: PhotoItem, error: AppError): void {
    this.excluded.push({ itemId: item.id, reason: excludeReasonForError(error.code) });
    this.itemErrors.push({ itemId: item.id, error: withItemId(error, item.id) });
  }
}

/** An unexpected `E_INTERNAL` gets `details.itemId` (as ingest does); others are kept as is. */
function withItemId(error: AppError, itemId: string): AppError {
  if (error.code !== 'E_INTERNAL' || error.details?.itemId !== undefined) return error;
  return new AppError('E_INTERNAL', error.message, {
    cause: error,
    details: { ...error.details, itemId },
  });
}

/** Started model clients. */
type Clients = { readonly embedding: EmbeddingClient | null; readonly faces: FacesClient | null };

/** Services of one run; the model clients start lazily on the first item that needs them. */
type Ctx = {
  readonly run: Run;
  readonly services: AnalysisServices;
  /** Starts the model clients once (memoized); may switch the cache to the actual model tag. */
  readonly ensureClients: () => Promise<Clients>;
  /** Complete records found under the actual model tag after a switch (skip the analysis). */
  readonly reread: ReadonlyMap<string, ItemFeatures>;
  readonly signal: AbortSignal;
  readonly writer: CacheWriter;
  readonly files: ReadonlyMap<string, File>;
};

async function cloneFor(ctx: Ctx, bitmap: ImageBitmap): Promise<ImageBitmap> {
  try {
    return await ctx.services.decoder.clone(bitmap);
  } catch (cause) {
    bitmap.close();
    throw new AppError('E_DECODE_FAILED', 'Bitmap could not be cloned', { cause });
  }
}

/** Tier-1 features of a tier-1 image (prd 3.2.1). Takes ownership of `bitmap`. */
async function tier1Features(ctx: Ctx, bitmap: ImageBitmap): Promise<ItemFeatures> {
  const copy = await cloneFor(ctx, bitmap);
  const { embedding } = await ctx.ensureClients().catch((error: unknown) => {
    bitmap.close();
    copy.close();
    throw error;
  });
  const [metrics, ml] = await Promise.all([
    ctx.run.measure('metrics1', () => ctx.services.metrics.tier1(bitmap, ctx.signal)),
    ctx.run.measure('clip', () => embedding!.analyze(copy, ctx.signal)),
  ]);
  ctx.run.stats.tier1 += 1;
  return {
    analysisVersion: ANALYSIS_VERSION,
    dHash: metrics.dHash,
    hist: metrics.hist,
    embedding: ml.embedding,
    zeroShot: ml.zeroShot,
    subject: ml.subject,
    aesthetic: ml.aesthetic,
    aestheticPrompt: ml.aestheticPrompt,
    sharpness: null,
    sharpnessTileMax: null,
    exposure: null,
    colorfulness: null,
    faces: null,
    tone: null, // prd 3.20.1: set by tier 2; stays null for items without tier 2
  };
}

/** Tier-2 features of the 512 image (prd 3.2.2, 3.20.1 tone). Takes ownership of `bitmap`. */
async function tier2Features(
  ctx: Ctx,
  base: ItemFeatures,
  bitmap: ImageBitmap,
): Promise<ItemFeatures> {
  const copy = await cloneFor(ctx, bitmap);
  const { faces: facesClient } = await ctx.ensureClients().catch((error: unknown) => {
    bitmap.close();
    copy.close();
    throw error;
  });
  const [metrics, faces] = await Promise.all([
    ctx.run.measure('metrics2', () => ctx.services.metrics.tier2(bitmap, ctx.signal)),
    ctx.run.measure('faces', () => facesClient!.analyze(copy, ctx.signal)),
  ]);
  ctx.run.stats.tier2 += 1;
  return { ...base, ...metrics, faces };
}

function fileOf(ctx: Ctx, item: MediaItem): File {
  const file = ctx.files.get(item.id);
  if (file === undefined) {
    throw new AppError('E_INTERNAL', 'Analysis: file of item missing', {
      details: { itemId: item.id },
    });
  }
  return file;
}

/** A complete record under the actual model tag (after a switch): counted as a cache hit. */
function cacheHit(ctx: Ctx, item: MediaItem): ItemFeatures | undefined {
  const hit = ctx.reread.get(item.id);
  if (hit !== undefined) ctx.run.stats.fromCache += 1;
  return hit;
}

/** Tier 1 (+ tier 2 when needed) or tier 2 only, of one photo. */
async function analyzePhoto(
  ctx: Ctx,
  item: PhotoItem,
  work: Work,
  cached: ItemFeatures | undefined,
): Promise<ItemFeatures> {
  await ctx.ensureClients(); // a photo always needs a model: start (and maybe switch tags) first
  const hit = cacheHit(ctx, item);
  if (hit !== undefined) return hit;
  const file = fileOf(ctx, item);
  const { decoder } = ctx.services;
  const wantTier2 = needsTier2(item);
  let base = cached;
  let tier2: ImageBitmap | null = null;
  try {
    if (work === 'tier1' || base === undefined) {
      const t1 = await ctx.run.measure(item.format, () =>
        decoder.tier1(item, file, wantTier2, ctx.signal),
      );
      tier2 = t1.tier2;
      if (wantTier2 && t1.decodePrimary) {
        // The HEVC decoder can work while CLIP reads the embedded thumbnail.
        // Keep both bitmaps in the same file slot and finish both branches before advancing.
        const [scene, primary] = await Promise.allSettled([
          tier1Features(ctx, t1.bitmap),
          ctx.run.measure(item.format, t1.decodePrimary),
        ]);
        if (primary.status === 'fulfilled') tier2 = primary.value;
        else if (isFatal(toAppError(primary.reason))) throw primary.reason;
        if (scene.status === 'rejected') throw scene.reason;
        if (primary.status === 'rejected') throw primary.reason;
        base = scene.value;
      } else {
        base = await tier1Features(ctx, t1.bitmap);
      }
      if (!wantTier2) return base;
    }
    const bitmap =
      tier2 ?? (await ctx.run.measure(item.format, () => decoder.tier2(item, file, ctx.signal)));
    tier2 = null; // ownership moves to tier2Features
    return await tier2Features(ctx, base, bitmap);
  } finally {
    tier2?.close();
  }
}

/**
 * Poster → tier-1 features (prd 3.2.3). No poster (codec unsupported) or a poster that failed
 * twice keeps the video with `features = null`. Only "codec unsupported" (deterministic on this
 * device) caches a "posterless" marker; a failed poster may be transient (decoder contention,
 * T2 timeout), so a re-run retries it — without starting any model. Only fatal errors propagate.
 */
async function analyzeVideo(ctx: Ctx, item: VideoItem): Promise<ItemFeatures | null> {
  try {
    const poster = await ctx.run.measure('poster', () =>
      ctx.services.decoder.poster(item, fileOf(ctx, item), ctx.signal),
    );
    if (poster === null) {
      ctx.writer.addPosterless(item.id);
      return null;
    }
    await ctx.ensureClients().catch((error: unknown) => {
      poster.close();
      throw error;
    });
    const hit = cacheHit(ctx, item);
    if (hit !== undefined) {
      poster.close();
      return hit;
    }
    return await tier1Features(ctx, poster);
  } catch (error) {
    const appError = toAppError(error, 'Unexpected poster failure');
    if (isFatal(appError)) throw appError;
    ctx.run.posterErrors.push({ itemId: item.id, error: withItemId(appError, item.id) });
    return null;
  }
}

/** Analyzes one item and records the outcome. Fatal errors propagate. */
async function analyzeItem(
  ctx: Ctx,
  item: MediaItem,
  work: Work,
  cached: ItemFeatures | undefined,
): Promise<void> {
  try {
    const features =
      item.kind === 'video'
        ? await analyzeVideo(ctx, item)
        : await analyzePhoto(ctx, item, work, cached);
    if (features !== null) {
      ctx.run.features.set(item.id, features);
      ctx.writer.add(item.id, features);
    }
  } catch (error) {
    const appError = toAppError(error, 'Unexpected analysis failure');
    if (isFatal(appError) || item.kind === 'video') throw appError;
    ctx.run.failPhoto(item, appError);
  }
  ctx.run.finished();
}

/**
 * Runs `task` over `list` with at most `limit` in flight. The first error aborts the rest
 * (`stop`) and is rethrown once every started task has settled.
 */
async function forEachLimited<T>(
  list: ReadonlyArray<T>,
  limit: number,
  stop: AbortController,
  task: (value: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const outcome: { failure: AppError | null } = { failure: null };
  const lane = async (): Promise<void> => {
    while (next < list.length && !stop.signal.aborted) {
      const value = list[next++] as T;
      try {
        await task(value);
      } catch (error) {
        outcome.failure ??= toAppError(error, 'Unexpected analysis failure');
        stop.abort();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, list.length)) }, lane));
  if (outcome.failure !== null) throw outcome.failure;
}

type Pending = { readonly item: MediaItem; readonly work: Work; readonly cached?: ItemFeatures };

/**
 * Reads the cache; fully cached items (and videos marked posterless) are recorded, the rest is
 * returned as pending work.
 */
async function readCache(
  run: Run,
  cache: AnalysisCache,
  items: ReadonlyArray<MediaItem>,
  ids: ModelIdentities,
): Promise<Pending[]> {
  const keys = items.map((i) => i.id);
  const records = await cache.getAnalysis?.(keys);
  const cachedById = records?.features ?? (await cache.getFeatures(keys));
  const posterless =
    records?.posterless ??
    (await cache.getPosterless(
      items.filter((i) => i.kind === 'video' && !cachedById.has(i.id)).map((i) => i.id),
    ));
  const pending: Pending[] = [];
  for (const item of items) {
    const cached = cachedById.get(item.id);
    if (item.kind === 'video' && posterless.has(item.id)) continue; // prd 3.2.3
    const work = workFor(item, cached, ids);
    if (work === 'none' && cached !== undefined) run.features.set(item.id, cached);
    else pending.push(cached === undefined ? { item, work } : { item, work, cached });
  }
  return pending;
}

function cancelled(): AppError {
  return new AppError('E_CANCELLED', 'Analysis cancelled');
}

/**
 * Rejects with `E_CANCELLED` as soon as `signal` aborts; a client that starts later is disposed.
 */
function raceAbort<T extends { dispose(): void }>(
  start: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  const disposeLate = (): void => {
    start.then(
      (client) => client.dispose(),
      () => undefined,
    );
  };
  if (signal.aborted) {
    disposeLate();
    return Promise.reject(cancelled());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      disposeLate();
      reject(cancelled());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    start.then(
      (client) => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) client.dispose();
        else resolve(client);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(toAppError(error));
      },
    );
  });
}

/** Only start models needed by cache misses. Late clients are disposed on cancellation. */
async function startClients(
  services: AnalysisServices,
  signal: AbortSignal,
  run: Run,
  pending: readonly Pending[],
): Promise<Clients> {
  const needEmbedding = pending.some((p) => p.work === 'tier1');
  const photoCount = pending.reduce((n, p) => n + Number(needsTier2(p.item)), 0);
  // Give model downloads priority. Overlap worker startup with the slower model.
  const ready = <T>(client: T): T => {
    if (!signal.aborted) services.metrics.warmup?.(pending.length);
    return client;
  };
  const [embedding, faces] = await Promise.allSettled([
    needEmbedding
      ? run.measure('loadClip', () => raceAbort(services.startEmbedding(), signal)).then(ready)
      : null,
    photoCount
      ? run
          .measure('loadFaces', () => raceAbort(services.startFaces(signal, photoCount), signal))
          .then(ready)
      : null,
  ]);
  if (embedding.status === 'rejected' || faces.status === 'rejected') {
    if (embedding.status === 'fulfilled') embedding.value?.dispose();
    if (faces.status === 'fulfilled') faces.value?.dispose();
    const failed: unknown =
      embedding.status === 'rejected' ? embedding.reason : (faces as PromiseRejectedResult).reason;
    throw signal.aborted ? cancelled() : toAppError(failed);
  }
  embedding.value?.onDegraded(run.warn);
  faces.value?.onDegraded(run.warn);
  return { embedding: embedding.value, faces: faces.value };
}

type Opened = { cache: AnalysisCache; ids: ModelIdentities };

function defaultOpenCache(
  modelTag: string,
  onWarning: (warning: AppError) => void,
): Promise<AnalysisCache> {
  return openAnalysisCache({ modelTag, onWarning });
}

async function openFor(
  options: AnalyzeTripOptions,
  run: Run,
  ids: ModelIdentities,
): Promise<Opened> {
  const open = options.openCache ?? defaultOpenCache;
  const cache = await open(analysisModelTag(ids), run.warn);
  cache.warnings.forEach(run.warn); // a warning raised while opening
  return { cache, ids };
}

/** Lazy, memoized client start of one run (see {@link Ctx.ensureClients}). */
class ClientStarter {
  clients: Clients | null = null;
  /** Caches opened for the actual model tag (closed by the run). */
  readonly opened: AnalysisCache[] = [];
  readonly reread = new Map<string, ItemFeatures>();
  private starting: Promise<Clients> | null = null;

  constructor(
    private readonly options: AnalyzeTripOptions,
    private readonly run: Run,
    private readonly services: AnalysisServices,
    private readonly expected: Opened,
    private readonly pending: ReadonlyArray<Pending>,
    private readonly signal: AbortSignal,
  ) {}

  ensure(writer: CacheWriter): Promise<Clients> {
    this.starting ??= this.start(writer);
    return this.starting;
  }

  /**
   * Starts the clients; when their identities differ from the expected ones (a model degraded),
   * reads the cache of the actual tag and writes there from now on (module doc: cache policy).
   */
  private async start(writer: CacheWriter): Promise<Clients> {
    const clients = await startClients(this.services, this.signal, this.run, this.pending);
    this.clients = clients;
    // Unused models retain the cache identity. A loaded but degraded model reports null.
    const actual = {
      embedding: clients.embedding ? clients.embedding.identity : this.expected.ids.embedding,
      faces: clients.faces ? clients.faces.identity : this.expected.ids.faces,
    };
    if (analysisModelTag(actual) === analysisModelTag(this.expected.ids)) return clients;
    const next = await openFor(this.options, this.run, actual);
    this.opened.push(next.cache);
    writer.switchTo(next.cache, actual);
    const found = await next.cache.getFeatures(this.pending.map((p) => p.item.id));
    for (const { item } of this.pending) {
      const cached = found.get(item.id);
      if (cached !== undefined && workFor(item, cached, actual) === 'none') {
        this.reread.set(item.id, cached);
      }
    }
    return clients;
  }
}

/**
 * Analyzes the pending items. Services are created here and disposed when the run ends; the model
 * clients start only when the first item needs them (a posterless video never does).
 */
async function analyzePending(
  options: AnalyzeTripOptions,
  run: Run,
  expected: Opened,
  pending: Pending[],
  signal: AbortSignal,
): Promise<void> {
  const services = options.createServices();
  let remaining = pending.length;
  const stop = new AbortController();
  const onAbort = (): void => stop.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  const starter = new ClientStarter(options, run, services, expected, pending, stop.signal);
  let finished = false;
  const writer = new CacheWriter(expected.cache, expected.ids, signal);
  const ctx: Ctx = {
    run,
    services,
    ensureClients: () => starter.ensure(writer),
    reread: starter.reread,
    signal: stop.signal,
    writer,
    files: options.files,
  };
  try {
    try {
      await forEachLimited(pending, services.metrics.size, stop, async (p) => {
        await analyzeItem(ctx, p.item, p.work, p.cached);
        services.decoder.finished?.(p.item.kind === 'video', --remaining);
      });
      writer.flush();
    } finally {
      await writer.drain();
    }
    if (signal.aborted) throw cancelled();
    finished = true;
  } finally {
    signal.removeEventListener('abort', onAbort);
    const embedding = starter.clients?.embedding;
    run.pixelCacheHits = embedding?.pixelCacheHits ?? 0;
    // Bounded: the client resolves pending replies when its worker is gone.
    await services.decoder.flush?.().catch(() => undefined);
    run.runtime = {
      decodeBackend: services.decoder.backendKind?.(),
      concurrency: services.decoder.concurrency,
      clipThreads: embedding?.threads ?? 0,
      heicPaths: services.decoder.heicPaths,
      hevcQueue: services.decoder.hevcQueue,
      posterStats: services.decoder.posterStats,
      clip: embedding?.activity,
      metrics: services.metrics.activity,
      faces: starter.clients?.faces?.activity,
    };
    if (embedding && !(finished && services.retainEmbedding?.(embedding))) embedding.dispose();
    starter.clients?.faces?.dispose();
    services.metrics.dispose();
    services.decoder.dispose();
    // The expected-tag cache belongs to analyzeTrip (closed there once); these were opened here.
    starter.opened.forEach((cache) => cache.close());
  }
}

/**
 * Analyzes a trip (prd 3.2): see the module doc for tiers, cache policy and resources.
 *
 * @throws AppError `E_CANCELLED` (resources released first), `E_OUT_OF_MEMORY` (prd §4 blocking),
 *   `E_INTERNAL` (failed worker pool or unexpected failure)
 */
export async function analyzeTrip(options: AnalyzeTripOptions): Promise<AnalyzeTripResult> {
  const signal = options.signal ?? new AbortController().signal;
  if (signal.aborted) throw cancelled();
  const run = new Run(options);
  const expected = await openFor(options, run, options.expected);
  try {
    const pending = await run.measure('cacheRead', () =>
      readCache(run, expected.cache, options.items, options.expected),
    );
    run.stats.fromCache = options.items.length - pending.length;
    run.done = run.stats.fromCache;
    run.progress();
    if (signal.aborted) throw cancelled();
    if (pending.length > 0) await analyzePending(options, run, expected, pending, signal);
  } finally {
    expected.cache.close(); // the only close of this handle
  }
  return {
    items: run.items(),
    excluded: run.excluded,
    itemErrors: run.itemErrors,
    posterErrors: run.posterErrors,
    warnings: run.warnings,
    stats: { ...run.stats },
    timings: run.timings,
    pixelCacheHits: run.pixelCacheHits,
    runtime: run.runtime,
  };
}
