/** Speed benchmarks (model × EP) and the preprocessing check against the Python reference. */
import * as Comlink from 'comlink';
import type { Ep } from './embed.worker';
import type { FacesApi } from './faces.worker';
import { timingStats } from './imageMetrics';
import { newEmbedWorker } from './pipeline';
import { cosine, zeroShot } from './scoring';
import { state, type VerifyResult } from './state';
import type { EmbedBenchResult, EmbeddingModelInfo, FaceBenchResult } from './types';

const fmtZs = (zs: Record<string, number>): string =>
  Object.entries(zs)
    .map(([k, v]) => `${k.slice(0, 4)}=${v.toFixed(2)}`)
    .join(' ');

/** Fresh worker per run (ORT numThreads is fixed per worker). First image = warm-up, excluded from stats. */
export async function benchEmbed(
  model: EmbeddingModelInfo,
  variant: string,
  ep: Ep,
  threads: number,
  blobs: readonly Blob[],
  batch: number,
): Promise<EmbedBenchResult> {
  const file = model.vision[variant];
  const empty = timingStats([]);
  const base = { model: model.id, variant, ep, threads, fileMb: (file?.sizeBytes ?? 0) / 1e6 };
  const fail = (error: string, fetchMs = 0): EmbedBenchResult => ({
    ...base,
    ok: false,
    error,
    fetchMs,
    sessionMs: 0,
    firstRunMs: 0,
    preprocess: empty,
    infer: empty,
    imagesPerSec: 0,
  });
  if (!file || blobs.length < 2) return fail('no file / not enough images');
  const { api, worker } = newEmbedWorker();
  try {
    const load = await api.load({
      url: `/${file.path}`,
      eps: [ep],
      threads,
      preprocess: model.preprocess,
    });
    if (!load.ok) return fail(load.error, load.fetchMs);
    const t0 = performance.now();
    await api.embed(blobs.slice(0, 1), 1);
    const firstRunMs = performance.now() - t0;
    const t1 = performance.now();
    const r = await api.embed(blobs.slice(1), batch);
    const wall = performance.now() - t1;
    return {
      ...base,
      ok: true,
      fetchMs: load.fetchMs,
      sessionMs: load.sessionMs,
      firstRunMs,
      preprocess: timingStats(r.preprocessMs),
      infer: timingStats(r.inferMs),
      imagesPerSec: (blobs.length - 1) / (wall / 1000),
    };
  } catch (e) {
    return fail(String(e));
  } finally {
    await api.dispose().catch(() => undefined);
    worker.terminate();
  }
}

export async function benchFaces(blobs: readonly Blob[]): Promise<FaceBenchResult[]> {
  const out: FaceBenchResult[] = [];
  for (const task of ['detector', 'landmarker'] as const) {
    const worker = new Worker(new URL('./faces.worker.ts', import.meta.url), { type: 'module' });
    try {
      const api = Comlink.wrap<FacesApi>(worker);
      out.push((await api.bench(blobs, task)).result);
    } finally {
      worker.terminate();
    }
  }
  return out;
}

function parseRef(
  data: unknown,
): Map<string, { embedding: Float32Array; zs: Record<string, number> }> {
  const out = new Map<string, { embedding: Float32Array; zs: Record<string, number> }>();
  const images =
    (
      data as {
        images?: Record<string, { embedding?: number[]; zeroShot?: Record<string, number> }>;
      }
    ).images ?? {};
  for (const [name, v] of Object.entries(images)) {
    out.set(name, { embedding: Float32Array.from(v.embedding ?? []), zs: v.zeroShot ?? {} });
  }
  return out;
}

/**
 * `variant` = quantized | fp16: fp16 (same resize, no int8) separates int8 kernel error from resize error.
 * Compares browser embeddings of the reference PNGs with tools/ml/reference_check.py output
 * (direct decode; via the prd tier-1 path: 256 px long-side JPEG; via the short-side-224 experiment). Target ≥ 0.99.
 */
export async function verifyPreprocessing(
  model: EmbeddingModelInfo,
  variant: string,
  threads: number,
  ep: Ep = 'wasm',
): Promise<VerifyResult[]> {
  const gol = new URLSearchParams(location.search).get('gol');
  const res = await fetch(`/models/ref/${model.id}.${variant}.json`);
  if (!res.ok) return [];
  const ref = parseRef(await res.json());
  const names = [...ref.keys()];
  const blobs = await Promise.all(
    names.map(async (n) => (await fetch(`/models/ref/${n}.png`)).blob()),
  );
  const file = model.vision[variant];
  if (!file) return [];
  const { api, worker } = newEmbedWorker();
  try {
    const load = await api.load({
      url: `/${file.path}`,
      eps: [ep],
      threads,
      preprocess: model.preprocess,
      ...(gol === 'disabled' || gol === 'basic' || gol === 'extended'
        ? { graphOptimizationLevel: gol }
        : {}),
    });
    if (!load.ok) return [];
    const direct = await api.embed(blobs, 1, 'direct');
    const tier1 = await api.embed(blobs, 1, 'tier1-256');
    const short = await api.embed(blobs, 1, 'short224');
    const ps = state.prompts.get(model.id);
    return names.map((name, i) => {
      const py = ref.get(name);
      const d = direct.embeddings.slice(i * direct.dim, (i + 1) * direct.dim);
      const t = tier1.embeddings.slice(i * tier1.dim, (i + 1) * tier1.dim);
      const sh = short.embeddings.slice(i * short.dim, (i + 1) * short.dim);
      return {
        model: model.id,
        variant,
        ep,
        image: name,
        direct: py ? cosine(py.embedding, d) : NaN,
        viaTier1: py ? cosine(py.embedding, t) : NaN,
        viaShort224: py ? cosine(py.embedding, sh) : NaN,
        pythonZs: py ? fmtZs(py.zs) : '',
        oursZs: ps ? fmtZs(zeroShot(d, ps, 'centroid')) : '',
      };
    });
  } finally {
    await api.dispose().catch(() => undefined);
    worker.terminate();
  }
}
