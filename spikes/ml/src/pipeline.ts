/** Analysis orchestration: features worker pool → embeddings per model (cached in IndexedDB). */
import * as Comlink from 'comlink';
import { ANALYSIS_VERSION, PHOTO_EXTENSIONS, poolSize } from './config';
import { cache } from './db';
import type { Ep, EmbedApi } from './embed.worker';
import type { FeaturesApi } from './features.worker';
import { itemId } from './ids';
import { state, type ModelKey } from './state';
import type { EmbeddingModelInfo, EmbeddingRecord, ItemRecord, Tier1Mode } from './types';

const SYSTEM_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

/** OS sidecar/system file — not user media. */
export function isSystemFile(name: string): boolean {
  return name.startsWith('._') || SYSTEM_NAMES.has(name.toLowerCase());
}

export type PickedFile = { readonly file: File; readonly relPath: string };
export type Progress = (phase: string, done: number, total: number) => void;

export function filterPhotos(files: Iterable<File>, limit: number): PickedFile[] {
  const out: PickedFile[] = [];
  let skipped = 0;
  let system = 0;
  for (const file of files) {
    // OS sidecars (macOS AppleDouble `._*`, .DS_Store, Thumbs.db) are not photos: ignore, count apart.
    if (isSystemFile(file.name)) {
      system++;
      continue;
    }
    const relPath = file.webkitRelativePath || file.name;
    const ext = (relPath.split('.').pop() ?? '').toLowerCase();
    if ((PHOTO_EXTENSIONS as readonly string[]).includes(ext)) out.push({ file, relPath });
    else skipped++;
  }
  state.skippedOther = skipped;
  state.skippedSystem = system;
  out.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return out.slice(0, limit);
}

export function newFeaturesWorker(): { api: Comlink.Remote<FeaturesApi>; worker: Worker } {
  const worker = new Worker(new URL('./features.worker.ts', import.meta.url), { type: 'module' });
  return { api: Comlink.wrap<FeaturesApi>(worker), worker };
}

export function newEmbedWorker(): { api: Comlink.Remote<EmbedApi>; worker: Worker } {
  const worker = new Worker(new URL('./embed.worker.ts', import.meta.url), { type: 'module' });
  return { api: Comlink.wrap<EmbedApi>(worker), worker };
}

/** Phase A: features for every photo; one decode at a time per worker (prd 3.13). */
export async function analyzeFeatures(
  picked: readonly PickedFile[],
  opts: { tier1Mode: Tier1Mode; faces: boolean },
  signal: AbortSignal,
  onProgress: Progress,
): Promise<void> {
  state.items = [];
  state.errors = [];
  const todo: PickedFile[] = [];
  for (const p of picked) {
    const id = await itemId(p.file, p.relPath);
    state.files.set(id, p.file);
    const hit = await cache.getItem(`${id}|${opts.tier1Mode}|v${String(ANALYSIS_VERSION)}`);
    if (hit && (!opts.faces || hit.faces !== null)) state.items.push(hit);
    else todo.push(p);
  }
  let done = picked.length - todo.length;
  onProgress('features', done, picked.length);
  const workers = Array.from(
    { length: Math.min(poolSize(), Math.max(1, todo.length)) },
    newFeaturesWorker,
  );
  const pending: ItemRecord[] = [];
  const flush = async (): Promise<void> => {
    const batch = pending.splice(0);
    if ((await cache.putItems(batch)) === 'E_STORAGE_QUOTA')
      state.warnings.push('E_STORAGE_QUOTA: features not cached');
  };
  try {
    const warn = await Promise.all(workers.map((w) => w.api.init(opts.faces)));
    for (const w of new Set(warn)) if (w) state.warnings.push(w);
    let next = 0;
    await Promise.all(
      workers.map(async (w) => {
        while (next < todo.length) {
          if (signal.aborted) throw new DOMException('cancelled', 'AbortError'); // E_CANCELLED
          const p = todo[next++];
          if (!p) break;
          const r = await w.api.analyze(p.file, p.relPath, opts.tier1Mode);
          if ('code' in r) state.errors.push(r);
          else {
            state.items.push(r);
            pending.push(r);
            if (pending.length >= 100) await flush(); // batched IndexedDB writes
          }
          onProgress('features', ++done, picked.length);
        }
      }),
    );
  } finally {
    await flush();
    for (const w of workers) w.worker.terminate();
  }
  state.items.sort((a, b) => a.timeMs - b.timeMs);
}

/** Phase B: embeddings of tier-1 images for one model/variant; prd 3.2.6 degrades on load failure. */
export async function embedItems(
  model: EmbeddingModelInfo,
  variant: string,
  opts: { eps: readonly Ep[]; threads: number; batch: number },
  signal: AbortSignal,
  onProgress: Progress,
): Promise<void> {
  const key: ModelKey = `${model.id}:${variant}`;
  const file = model.vision[variant];
  if (!file) return;
  const map = new Map<string, Float32Array>();
  const todo: ItemRecord[] = [];
  for (const it of state.items) {
    const hit = await cache.getEmb(`${key}|${it.key}`);
    if (hit) map.set(it.id, hit.embedding);
    else todo.push(it);
  }
  const cached = map.size;
  onProgress(`embed ${key}`, map.size, state.items.length);
  if (todo.length === 0) {
    state.emb.set(key, map);
    state.embRuns.set(
      key,
      state.embRuns.get(key) ?? { ep: 'cache', loadMs: 0, preprocessMs: [], inferMs: [], cached },
    );
    return;
  }
  const { api, worker } = newEmbedWorker();
  try {
    const t0 = performance.now();
    const load = await api.load({
      url: `/${file.path}`,
      eps: opts.eps,
      threads: opts.threads,
      preprocess: model.preprocess,
    });
    if (!load.ok) {
      state.warnings.push(`${key}: ${load.error} → degraded mode (dHash only), prd 3.2.6`);
      return;
    }
    const loadMs = performance.now() - t0;
    const preprocessMs: number[] = [];
    const inferMs: number[] = [];
    for (let i = 0; i < todo.length; i += 32) {
      if (signal.aborted) throw new DOMException('cancelled', 'AbortError');
      const chunk = todo.slice(i, i + 32);
      const r = await api.embed(
        chunk.map((c) => c.tier1),
        opts.batch,
      );
      preprocessMs.push(...r.preprocessMs);
      inferMs.push(...r.inferMs);
      const recs: EmbeddingRecord[] = chunk.map((c, j) => {
        const embedding = r.embeddings.slice(j * r.dim, (j + 1) * r.dim);
        map.set(c.id, embedding);
        return {
          key: `${key}|${c.key}`,
          embedding,
          preprocessMs: r.preprocessMs[j] ?? 0,
          inferMs: r.inferMs[j] ?? 0,
        };
      });
      if ((await cache.putEmbs(recs)) === 'E_STORAGE_QUOTA')
        state.warnings.push('E_STORAGE_QUOTA: embeddings not cached');
      onProgress(`embed ${key} (${load.ep})`, map.size, state.items.length);
    }
    state.emb.set(key, map);
    state.embRuns.set(key, { ep: load.ep, loadMs, preprocessMs, inferMs, cached });
  } finally {
    await api.dispose().catch(() => undefined);
    worker.terminate();
  }
}
