/**
 * IndexedDB cache of analysis results (prd 3.9).
 *
 * - Features are stored per `item.id` under the key `[analysisVersion, modelTag, itemId]`
 *   (prd 3.9.1; planning §3: the key includes model, variant and execution provider). Re-picking the
 *   same folder reuses them; entries of other `analysisVersion`s are pruned on open. Optional
 *   fields added without a version bump (`tone`, prd 3.20.1) may be absent in older records.
 * - Plan overrides are stored per trip key = SHA-256 of the sorted item ids (prd 3.9.2).
 * - Any storage failure (quota, IndexedDB unavailable, open blocked, connection lost) emits one
 *   `E_STORAGE_QUOTA` warning and switches the cache to a no-op mode: reads miss, writes are
 *   dropped, the pipeline continues without caching (prd 3.9.3, prd §4).
 *
 * Privacy: only derived features and overrides are stored — no file bytes, thumbnails or metadata.
 */
import {
  ANALYSIS_VERSION,
  AppError,
  type ErrorDetailValue,
  type ItemFeatures,
  itemFeaturesSchema,
  type PlanOverrides,
  safeParsePlanOverrides,
} from '@trip-pack/core';
import { type DBSchema, type IDBPDatabase, openDB } from 'idb';

/** Default IndexedDB database name. */
export const CACHE_DB_NAME = 'trip-pack-analysis';
/** Schema version of the cache database; an upgrade drops and recreates every store. */
export const CACHE_SCHEMA_VERSION = 1;
/** Feature records written per transaction (reels-media-pipeline §0: ≈100 items per transaction). */
export const CACHE_WRITE_BATCH_SIZE = 100;

const FEATURES_STORE = 'features';
const OVERRIDES_STORE = 'overrides';

/** `[analysisVersion, modelTag, itemId]`. */
type FeatureKey = [number, string, string];

/**
 * Marker of a video analyzed without features: no poster (codec unsupported or decode failed
 * twice, prd 3.2.3). Stored under the video's feature key so re-runs do not retry it.
 */
type PosterlessRecord = { readonly analysisVersion: number; readonly posterless: true };

interface CacheDb extends DBSchema {
  features: { key: FeatureKey; value: ItemFeatures | PosterlessRecord | Float32Array };
  overrides: { key: string; value: PlanOverrides };
}

type Db = IDBPDatabase<CacheDb>;

/** Clear computed features and pixel vectors without touching edits or model assets. */
export async function clearAnalysisFeatures(dbName = CACHE_DB_NAME): Promise<void> {
  const db = await openCacheDb(dbName, () => db.close());
  try {
    await db.clear(FEATURES_STORE);
  } finally {
    db.close();
  }
}

/** Auxiliary CLIP vectors share the analysis DB and its version pruning, never the item keys. */
export type ClipCache = {
  get(key: string): Promise<Float32Array | null>;
  put(key: string, vector: Float32Array): Promise<void>;
  close(): void;
};

export async function openClipCache(model: string, dbName = CACHE_DB_NAME): Promise<ClipCache> {
  const key = (digest: string): FeatureKey => [ANALYSIS_VERSION, `clip-pixels:${model}`, digest];
  const db = await openCacheDb(dbName, () => db.close());
  return {
    async get(digest) {
      const record = await db.get(FEATURES_STORE, key(digest));
      return record instanceof Float32Array ? record : null;
    },
    async put(digest, vector) {
      await db.put(FEATURES_STORE, vector, key(digest));
    },
    close: () => db.close(),
  };
}

/** Why the cache went into no-op mode (`details.reason` of the `E_STORAGE_QUOTA` warning). */
export type CacheDegradeReason = 'quota' | 'unavailable' | 'blocked' | 'lost' | 'failed';

/** Options of {@link openAnalysisCache}. */
export type AnalysisCacheOptions = {
  /**
   * Identifies every model whose output is part of {@link ItemFeatures}: embedding model, variant
   * and execution provider, aesthetic head, face model (planning §3), e.g.
   * `"clip-b32:int8:wasm|aes-v1|face-v1"`. Features computed with another tag are not reused.
   * Must be non-empty.
   */
  readonly modelTag: string;
  /** Feature version; defaults to {@link ANALYSIS_VERSION} (prd 3.9.1). */
  readonly analysisVersion?: number;
  /** Database name; defaults to {@link CACHE_DB_NAME} (tests use unique names). */
  readonly dbName?: string;
  /** Called once when the cache degrades to no-op mode (prd 3.9.3). */
  readonly onWarning?: (warning: AppError) => void;
};

/** One feature record to write. */
export type CachedFeaturesEntry = {
  readonly itemId: string;
  readonly features: ItemFeatures;
};

type AnalysisRecords = {
  readonly features: ReadonlyMap<string, ItemFeatures>;
  readonly posterless: ReadonlySet<string>;
};

/**
 * Analysis cache handle. Never throws for storage problems: on failure it degrades to no-op mode
 * and records one `E_STORAGE_QUOTA` warning (prd 3.9.3).
 */
export type AnalysisCache = {
  /** `false` after a storage failure or {@link AnalysisCache.close}: reads miss, writes are dropped. */
  readonly enabled: boolean;
  /** Warnings raised so far (at most one `E_STORAGE_QUOTA`). */
  readonly warnings: ReadonlyArray<AppError>;
  /**
   * Cached features of `itemIds` for this cache's `analysisVersion` + `modelTag` (prd 3.9.1).
   * Missing, stale or invalid records are absent from the map.
   */
  getFeatures(itemIds: ReadonlyArray<string>): Promise<ReadonlyMap<string, ItemFeatures>>;
  /** Read both kinds of records in one transaction when the backend supports it. */
  getAnalysis?(itemIds: ReadonlyArray<string>): Promise<AnalysisRecords>;
  /**
   * Writes (or overwrites) feature records in batches of {@link CACHE_WRITE_BATCH_SIZE}. The
   * pipeline is progressive: write tier-1 features first and the merged tier-1 + tier-2 record
   * later under the same item id. Entries whose `analysisVersion` differs from the cache's are
   * skipped. Typed-array views over larger or shared buffers are compacted before storing.
   */
  putFeatures(entries: ReadonlyArray<CachedFeaturesEntry>): Promise<void>;
  /** Ids among `itemIds` stored as "video without a poster" (prd 3.2.3) for this version + tag. */
  getPosterless(itemIds: ReadonlyArray<string>): Promise<ReadonlySet<string>>;
  /** Marks videos as analyzed without a poster (prd 3.2.3); same batching as `putFeatures`. */
  putPosterless(itemIds: ReadonlyArray<string>): Promise<void>;
  /** Overrides stored for `tripKey` (prd 3.9.2); `null` when absent or invalid. */
  getOverrides(tripKey: string): Promise<PlanOverrides | null>;
  /** Stores the current overrides of the trip (prd 3.9.2). */
  putOverrides(tripKey: string, overrides: PlanOverrides): Promise<void>;
  /** Closes the connection; the handle becomes a no-op (no warning). Idempotent. */
  close(): void;
};

/**
 * Canonical input of the trip key (prd 3.9.2): unique item ids sorted by UTF-16 code units and
 * joined by `'\n'`. Order-independent and locale-independent.
 */
export function tripKeyInput(itemIds: ReadonlyArray<string>): string {
  return [...new Set(itemIds)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join('\n');
}

/**
 * Trip key (prd 3.9.2): lowercase hex SHA-256 of {@link tripKeyInput}. Requires WebCrypto
 * (checked at startup, prd 3.1.4).
 *
 * @throws AppError `E_INTERNAL` when `crypto.subtle` is missing or the digest fails
 */
export async function computeTripKey(itemIds: ReadonlyArray<string>): Promise<string> {
  const bytes = new TextEncoder().encode(tripKeyInput(itemIds));
  let digest: Uint8Array;
  try {
    digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  } catch (error) {
    throw new AppError('E_INTERNAL', 'Trip key: SHA-256 digest failed', { cause: error });
  }
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Opens the analysis cache. Never rejects for storage problems: when IndexedDB is unavailable or
 * the open fails/is blocked, the returned handle is already in no-op mode with an
 * `E_STORAGE_QUOTA` warning (prd 3.9.3). Prunes features of other `analysisVersion`s.
 *
 * @throws AppError `E_INTERNAL` when `modelTag` is empty (programming error)
 */
export async function openAnalysisCache(options: AnalysisCacheOptions): Promise<AnalysisCache> {
  if (options.modelTag.length === 0) {
    throw new AppError('E_INTERNAL', 'Analysis cache: modelTag must not be empty');
  }
  const cache = new IdbAnalysisCache(options);
  await cache.open(options.dbName ?? CACHE_DB_NAME);
  return cache;
}

class IdbAnalysisCache implements AnalysisCache {
  private db: Db | null = null;
  private closed = false;
  private readonly warningList: AppError[] = [];
  private readonly analysisVersion: number;
  private readonly modelTag: string;
  private readonly onWarning: ((warning: AppError) => void) | undefined;

  constructor(options: AnalysisCacheOptions) {
    this.analysisVersion = options.analysisVersion ?? ANALYSIS_VERSION;
    this.modelTag = options.modelTag;
    this.onWarning = options.onWarning;
  }

  get enabled(): boolean {
    return this.db !== null;
  }

  get warnings(): ReadonlyArray<AppError> {
    return this.warningList;
  }

  async open(dbName: string): Promise<void> {
    try {
      // Inside the try: the `indexedDB` getter itself throws `SecurityError` in sandboxed frames.
      if (typeof indexedDB === 'undefined') {
        this.degrade('unavailable', null);
        return;
      }
      this.db = await openCacheDb(dbName, (reason) => this.degrade(reason, null));
    } catch (error) {
      this.degrade(classifyOpenError(error), error);
      return;
    }
    await this.run(undefined, (db) => pruneOtherVersions(db, this.analysisVersion));
  }

  async getFeatures(itemIds: ReadonlyArray<string>): Promise<ReadonlyMap<string, ItemFeatures>> {
    return (await this.getAnalysis(itemIds)).features;
  }

  async getAnalysis(itemIds: ReadonlyArray<string>): Promise<AnalysisRecords> {
    const empty: AnalysisRecords = { features: new Map(), posterless: new Set() };
    if (itemIds.length === 0) return empty;
    return this.run(empty, async (db) => {
      const tx = db.transaction(FEATURES_STORE, 'readonly');
      const [records] = await Promise.all([
        Promise.all(itemIds.map((id) => tx.store.get(this.key(id)))),
        tx.done,
      ]);
      const features = new Map<string, ItemFeatures>();
      const posterless = new Set<string>();
      records.forEach((record: unknown, i) => {
        const id = itemIds[i];
        if (id === undefined) return;
        if (this.isPosterless(record)) {
          posterless.add(id);
          return;
        }
        const value = this.validFeatures(record);
        if (value !== null) features.set(id, value);
      });
      return { features, posterless };
    });
  }

  async putFeatures(entries: ReadonlyArray<CachedFeaturesEntry>): Promise<void> {
    const current = entries
      .filter((e) => e.features.analysisVersion === this.analysisVersion)
      .map((e) => ({ itemId: e.itemId, value: compactFeatures(e.features) }));
    await this.putRecords(current);
  }

  async getPosterless(itemIds: ReadonlyArray<string>): Promise<ReadonlySet<string>> {
    const empty: ReadonlySet<string> = new Set();
    if (itemIds.length === 0) return empty;
    return this.run(empty, async (db) => {
      const tx = db.transaction(FEATURES_STORE, 'readonly');
      const [records] = await Promise.all([
        Promise.all(itemIds.map((id) => tx.store.get(this.key(id)))),
        tx.done,
      ]);
      const result = new Set<string>();
      records.forEach((record: unknown, i) => {
        const id = itemIds[i];
        if (id !== undefined && this.isPosterless(record)) result.add(id);
      });
      return result;
    });
  }

  async putPosterless(itemIds: ReadonlyArray<string>): Promise<void> {
    const value: PosterlessRecord = { analysisVersion: this.analysisVersion, posterless: true };
    await this.putRecords(itemIds.map((itemId) => ({ itemId, value })));
  }

  private async putRecords(
    records: ReadonlyArray<{ itemId: string; value: ItemFeatures | PosterlessRecord }>,
  ): Promise<void> {
    for (let start = 0; start < records.length; start += CACHE_WRITE_BATCH_SIZE) {
      const batch = records.slice(start, start + CACHE_WRITE_BATCH_SIZE);
      const ok = await this.run(false, async (db) => {
        const tx = db.transaction(FEATURES_STORE, 'readwrite');
        const puts = batch.map((r) => tx.store.put(r.value, this.key(r.itemId)));
        await commitWrites(tx, puts);
        return true;
      });
      if (!ok) return; // degraded: drop the rest (prd 3.9.3)
    }
  }

  private isPosterless(record: unknown): boolean {
    if (typeof record !== 'object' || record === null) return false;
    const r = record as Partial<PosterlessRecord>;
    return r.posterless === true && r.analysisVersion === this.analysisVersion;
  }

  async getOverrides(tripKey: string): Promise<PlanOverrides | null> {
    return this.run(null, async (db) => {
      const stored: unknown = await db.get(OVERRIDES_STORE, tripKey);
      if (stored === undefined) return null;
      const parsed = safeParsePlanOverrides(stored);
      return parsed.ok ? parsed.value : null; // corrupt entry = missing
    });
  }

  async putOverrides(tripKey: string, overrides: PlanOverrides): Promise<void> {
    await this.run(undefined, async (db) => {
      const tx = db.transaction(OVERRIDES_STORE, 'readwrite');
      await commitWrites(tx, [tx.store.put(overrides, tripKey)]);
    });
  }

  close(): void {
    this.closed = true;
    this.db?.close();
    this.db = null;
  }

  private key(itemId: string): FeatureKey {
    return [this.analysisVersion, this.modelTag, itemId];
  }

  private validFeatures(record: unknown): ItemFeatures | null {
    if (record === undefined) return null;
    const parsed = itemFeaturesSchema.safeParse(record);
    if (!parsed.success || parsed.data.analysisVersion !== this.analysisVersion) return null;
    return parsed.data;
  }

  /**
   * Runs `op` on the open connection; any failure degrades the cache and yields `fallback`.
   * Programming errors (see {@link isProgrammingError}) also degrade, and are logged once
   * (reels-conventions §3): the cache is disabled afterwards, so `run` cannot log again.
   */
  private async run<T>(fallback: T, op: (db: Db) => Promise<T>): Promise<T> {
    const db = this.db;
    if (db === null) return fallback;
    try {
      return await op(db);
    } catch (error) {
      if (isProgrammingError(error)) console.error('[analysis-cache] unexpected', error);
      this.degrade(isQuotaError(error) ? 'quota' : 'failed', error);
      return fallback;
    }
  }

  /** Switches to no-op mode and emits the single `E_STORAGE_QUOTA` warning (prd 3.9.3). */
  private degrade(reason: CacheDegradeReason, cause: unknown): void {
    const db = this.db;
    this.db = null;
    db?.close();
    if (this.closed || this.warningList.length > 0) return;
    const details: Record<string, ErrorDetailValue> = { reason };
    const warning = new AppError('E_STORAGE_QUOTA', `Analysis cache disabled: ${reason}`, {
      details,
      ...(cause === null ? {} : { cause }),
    });
    this.warningList.push(warning);
    this.onWarning?.(warning);
  }
}

/**
 * Opens the database. Rejects with a `BlockedError` DOMException when another connection (another
 * tab with an older schema) blocks the upgrade; the late connection is closed if it opens later.
 * `onLost` fires when the open connection must be given up (newer schema in another tab, or the
 * browser terminated it).
 */
async function openCacheDb(
  dbName: string,
  onLost: (reason: CacheDegradeReason) => void,
): Promise<Db> {
  let rejectBlocked: (error: unknown) => void = () => undefined;
  const blocked = new Promise<never>((_, reject) => {
    rejectBlocked = reject;
  });
  const opening = openDB<CacheDb>(dbName, CACHE_SCHEMA_VERSION, {
    upgrade(db) {
      // The cache is disposable: any schema change drops everything and starts over.
      for (const name of Array.from(db.objectStoreNames)) db.deleteObjectStore(name);
      db.createObjectStore(FEATURES_STORE);
      db.createObjectStore(OVERRIDES_STORE);
    },
    blocked: () => rejectBlocked(new DOMException('Cache upgrade blocked', 'BlockedError')),
    blocking: () => onLost('lost'),
    terminated: () => onLost('lost'),
  });
  try {
    return await Promise.race([opening, blocked]);
  } catch (error) {
    opening.then(
      (db) => db.close(),
      () => undefined,
    );
    throw error;
  }
}

/**
 * Waits for a write transaction to commit. Request promises are only drained: when a transaction
 * aborts, every pending request rejects with a generic `AbortError` while the real cause (e.g.
 * `QuotaExceededError` at commit) is `tx.error`, which `tx.done` rejects with.
 */
async function commitWrites(
  tx: { readonly done: Promise<void> },
  requests: ReadonlyArray<Promise<unknown>>,
): Promise<void> {
  for (const request of requests) void request.catch(() => undefined);
  await tx.done;
}

/** Deletes features of every other `analysisVersion` (prd 3.9.1: a version bump invalidates). */
async function pruneOtherVersions(db: Db, analysisVersion: number): Promise<void> {
  const tx = db.transaction(FEATURES_STORE, 'readwrite');
  await Promise.all([
    // Keys `[v, tag, id]` with v < analysisVersion sort below `[analysisVersion]`.
    tx.store.delete(IDBKeyRange.upperBound([analysisVersion], true)),
    // An array sorts above every string, so `[analysisVersion, []]` bounds the current version.
    tx.store.delete(IDBKeyRange.lowerBound([analysisVersion, []], true)),
    tx.done,
  ]);
}

function errorName(error: unknown): string | null {
  return error instanceof Error || error instanceof DOMException ? error.name : null;
}

/**
 * Quota is recognized only by `QuotaExceededError` (Chrome, Firefox and Safari report IndexedDB
 * quota with this name). `UnknownError` (disk/backing-store failures) is not reclassified as quota:
 * it still degrades the cache, with reason `failed`.
 */
function isQuotaError(error: unknown): boolean {
  return errorName(error) === 'QuotaExceededError';
}

/** Errors caused by our own data or calls (non-cloneable value, invalid key, wrong API use). */
function isProgrammingError(error: unknown): boolean {
  const name = errorName(error);
  return name === 'DataCloneError' || name === 'DataError' || name === 'TypeError';
}

function classifyOpenError(error: unknown): CacheDegradeReason {
  if (isQuotaError(error)) return 'quota';
  return errorName(error) === 'BlockedError' ? 'blocked' : 'unavailable';
}

/**
 * Copies typed arrays that are views over a larger or shared buffer: structured clone would store
 * the whole buffer, and a `SharedArrayBuffer` cannot be stored at all.
 */
function compactArray(array: Float32Array): Float32Array {
  const owned =
    array.buffer instanceof ArrayBuffer &&
    array.byteOffset === 0 &&
    array.byteLength === array.buffer.byteLength;
  return owned ? array : array.slice();
}

function compactFeatures(features: ItemFeatures): ItemFeatures {
  const { tone, ...rest } = features;
  const compact: ItemFeatures = {
    ...rest,
    hist: compactArray(features.hist),
    embedding: features.embedding === null ? null : compactArray(features.embedding),
  };
  // prd 3.20.1: an absent `tone` stays absent (the record predates 3.20 → tier 2 re-runs)
  if (tone === undefined) return compact;
  return {
    ...compact,
    tone: tone === null ? null : { lumaHist: compactArray(tone.lumaHist), midMean: tone.midMean },
  };
}
