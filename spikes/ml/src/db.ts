/** Minimal IndexedDB cache (prd 3.9): item features + embeddings, so calibration re-runs skip analysis. */
import type { EmbeddingRecord, ItemRecord } from './types';

const DB_NAME = 'trip-pack-spike-ml';
const DB_VERSION = 1;
type Store = 'items' | 'emb';

let dbPromise: Promise<IDBDatabase> | null = null;

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed'));
  });
}

function open(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('items', { keyPath: 'key' });
      r.result.createObjectStore('emb', { keyPath: 'key' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('IndexedDB open failed'));
  });
  return dbPromise;
}

async function get<T>(store: Store, key: string): Promise<T | undefined> {
  const db = await open();
  return req(db.transaction(store).objectStore(store).get(key) as IDBRequest<T | undefined>);
}

/** Writes one batch in a single transaction. Returns 'E_STORAGE_QUOTA' instead of throwing on quota errors. */
async function putMany(
  store: Store,
  values: readonly unknown[],
): Promise<'ok' | 'E_STORAGE_QUOTA'> {
  if (values.length === 0) return 'ok';
  const db = await open();
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const v of values) os.put(v);
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve('ok');
    tx.onabort = () => {
      if (tx.error?.name === 'QuotaExceededError') resolve('E_STORAGE_QUOTA');
      else reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    };
  });
}

export const cache = {
  getItem: (key: string) => get<ItemRecord>('items', key),
  putItems: (items: readonly ItemRecord[]) => putMany('items', items),
  getEmb: (key: string) => get<EmbeddingRecord>('emb', key),
  putEmbs: (embs: readonly EmbeddingRecord[]) => putMany('emb', embs),
  async clear(): Promise<void> {
    const db = await open();
    const tx = db.transaction(['items', 'emb'], 'readwrite');
    tx.objectStore('items').clear();
    tx.objectStore('emb').clear();
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('clear failed'));
    });
  },
  /** Embeddings only (features and labels stay; labels live in localStorage, not here). */
  async clearEmb(): Promise<void> {
    const db = await open();
    const tx = db.transaction('emb', 'readwrite');
    tx.objectStore('emb').clear();
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('clear failed'));
    });
  },
  async persist(): Promise<boolean> {
    return navigator.storage.persist();
  },
};
