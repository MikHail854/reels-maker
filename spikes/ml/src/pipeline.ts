/** Analysis orchestration: features worker pool → embeddings per model (cached in IndexedDB). */
import * as Comlink from 'comlink';
import { ANALYSIS_VERSION, PHOTO_EXTENSIONS, poolSize } from './config';
import { cache } from './db';
import type { Ep, EmbedApi } from './embed.worker';
import type { FeaturesApi } from './features.worker';
import { itemId } from './ids';
import { state, type ModelKey } from './state';
import type { EmbeddingModelInfo, EmbeddingRecord, ItemRecord, Tier1Mode } from './types';
import { cosine } from './scoring';
import { embeddingValidity, quantiles, type Quantiles } from './validity';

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

/**
 * ORT Web 1.31.1 WebGPU EP computes wrong embeddings (docs/spikes/ml.md "Root cause"): int8 graphs
 * give cos 0.23–0.49 to the Python reference on a real AMD GPU AND on SwiftShader (degenerate on the
 * trip), fp16 drifts to 0.73–0.97 (AMD) or returns zeros (SwiftShader). WASM matches Python
 * (int8 ≥ 0.987, fp16 1.0000). Unless explicitly allowed for a test, WebGPU is removed → WASM.
 */
export function effectiveEps(
  eps: readonly Ep[],
  allowWebGpu: boolean,
): { eps: Ep[]; blocked: boolean } {
  if (allowWebGpu || !eps.includes('webgpu')) return { eps: [...eps], blocked: false };
  const rest = eps.filter((e) => e !== 'webgpu');
  return { eps: rest.length ? rest : ['wasm'], blocked: true };
}

/** Cache key of one embedding: model:variant + EP actually used + item key (tier-1 mode, ANALYSIS_VERSION). */
export function embCacheKey(key: ModelKey, ep: string, itemKey: string): string {
  return `${key}|${ep}|${itemKey}`;
}

async function cachedEmbs(key: ModelKey, ep: string): Promise<Map<string, Float32Array>> {
  const map = new Map<string, Float32Array>();
  for (const it of state.items) {
    const hit = await cache.getEmb(embCacheKey(key, ep, it.key));
    if (hit) map.set(it.id, hit.embedding);
  }
  return map;
}

/**
 * Per-item cosine against WASM vectors of the same model (any variant) already in the cache: shows
 * EP drift (e.g. fp16 on WebGPU vs fp16 on WASM) and int8 error (int8 vs fp16, both WASM).
 */
async function agreement(
  model: EmbeddingModelInfo,
  key: ModelKey,
  ep: string,
  map: ReadonlyMap<string, Float32Array>,
): Promise<Record<string, Quantiles>> {
  const out: Record<string, Quantiles> = {};
  for (const v of Object.keys(model.vision)) {
    const ref: ModelKey = `${model.id}:${v}`;
    if (ref === key && ep === 'wasm') continue;
    const other = await cachedEmbs(ref, 'wasm');
    const cos: number[] = [];
    for (const [id, e] of map) {
      const o = other.get(id);
      if (o) cos.push(cosine(e, o));
    }
    if (cos.length) out[`${v}@wasm`] = quantiles(cos);
  }
  return out;
}

async function recordValidity(
  model: EmbeddingModelInfo,
  key: ModelKey,
  ep: string,
  map: Map<string, Float32Array>,
): Promise<void> {
  const head = model.aestheticHead ? state.heads.get(model.aestheticHead) : undefined;
  const v = embeddingValidity(state.items, map, state.prompts.get(model.id), head);
  state.validity.set(key, { ...v, agreement: await agreement(model, key, ep, map) });
  if (v.degenerate) state.warnings.push(`${key}: DEGENERATE embeddings — ${v.reasons.join('; ')}`);
}

/** Phase B: embeddings of tier-1 images for one model/variant; prd 3.2.6 degrades on load failure. */
export async function embedItems(
  model: EmbeddingModelInfo,
  variant: string,
  opts: { eps: readonly Ep[]; threads: number; batch: number; allowWebGpu: boolean },
  signal: AbortSignal,
  onProgress: Progress,
): Promise<void> {
  const key: ModelKey = `${model.id}:${variant}`;
  const file = model.vision[variant];
  if (!file) return;
  const { eps, blocked } = effectiveEps(opts.eps, opts.allowWebGpu);
  if (blocked)
    state.warnings.push(
      `${key}: WebGPU EP blocked (wrong embeddings in ORT Web 1.31.1) → WASM; see docs/spikes/ml.md`,
    );
  const run = { requestedEps: opts.eps.join('→'), blockedWebGpu: blocked, threads: opts.threads };
  // A full cache hit for one EP needs no session; vectors of different EPs are never mixed.
  for (const ep of eps) {
    const hits = await cachedEmbs(key, ep);
    if (hits.size === state.items.length && hits.size > 0) {
      state.emb.set(key, hits);
      state.embRuns.set(key, {
        ep,
        ...run,
        loadMs: 0,
        preprocessMs: [],
        inferMs: [],
        cached: hits.size,
      });
      await recordValidity(model, key, ep, hits);
      onProgress(`embed ${key} (${ep}, cache)`, hits.size, state.items.length);
      return;
    }
  }
  const { api, worker } = newEmbedWorker();
  try {
    const t0 = performance.now();
    const load = await api.load({
      url: `/${file.path}`,
      eps,
      threads: opts.threads,
      preprocess: model.preprocess,
    });
    if (!load.ok) {
      state.warnings.push(`${key}: ${load.error} → degraded mode (dHash only), prd 3.2.6`);
      return;
    }
    const loadMs = performance.now() - t0;
    const map = await cachedEmbs(key, load.ep);
    const cached = map.size;
    const todo = state.items.filter((it) => !map.has(it.id));
    const preprocessMs: number[] = [];
    const inferMs: number[] = [];
    onProgress(`embed ${key} (${load.ep})`, map.size, state.items.length);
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
          key: embCacheKey(key, load.ep, c.key),
          ep: load.ep,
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
    state.embRuns.set(key, { ep: load.ep, ...run, loadMs, preprocessMs, inferMs, cached });
    await recordValidity(model, key, load.ep, map);
  } finally {
    await api.dispose().catch(() => undefined);
    worker.terminate();
  }
}
