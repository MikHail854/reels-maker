/**
 * Embedding worker: ONNX Runtime Web image encoder (WebGPU EP → WASM EP, prd 3.13 / planning §3).
 * WASM threads need crossOriginIsolated (COOP/COEP in vite.config.ts). ORT wasm is served from /ort/.
 * One worker per (model, EP, threads) run: ORT's numThreads is fixed at first session creation.
 */
import * as Comlink from 'comlink';
import * as ort from 'onnxruntime-web';
import { drawOriented, fitShortSide, preprocess, toJpeg } from './canvas';
import { TIER1_LONG_SIDE_PX, TIER1_SHORT_SIDE_EXPERIMENT_PX } from './config';
import type { PreprocessConfig } from './types';

ort.env.wasm.wasmPaths = '/ort/';

export type Ep = 'webgpu' | 'wasm';
export type LoadOptions = {
  url: string;
  eps: readonly Ep[];
  threads: number;
  preprocess: PreprocessConfig;
  /** ORT graph optimization level (default 'all'); test knob for the WebGPU numerics investigation. */
  graphOptimizationLevel?: 'disabled' | 'basic' | 'extended' | 'all';
};
export type LoadResult =
  | {
      ok: true;
      ep: Ep;
      fetchMs: number;
      sessionMs: number;
      sizeBytes: number;
      output: string;
      crossOriginIsolated: boolean;
    }
  | { ok: false; error: string; fetchMs: number };
export type EmbedResult = {
  embeddings: Float32Array;
  dim: number;
  preprocessMs: number[];
  inferMs: number[];
};

let session: ort.InferenceSession | null = null;
let cfg: PreprocessConfig | null = null;
let outputName = '';

function halfToFloat(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const f = h & 0x3ff;
  if (e === 0) return s * 2 ** -14 * (f / 1024);
  if (e === 31) return f ? NaN : s * Infinity;
  return s * 2 ** (e - 15) * (1 + f / 1024);
}

function toFloat32(t: ort.Tensor): Float32Array {
  if (t.data instanceof Float32Array) return t.data;
  if (t.type === 'float16' && t.data instanceof Uint16Array)
    return Float32Array.from(t.data, halfToFloat);
  if (ArrayBuffer.isView(t.data) && 'length' in t.data)
    return Float32Array.from(t.data as ArrayLike<number>);
  throw new Error(`unsupported output tensor type ${t.type}`);
}

function l2normalizeRows(data: Float32Array, dim: number): void {
  for (let r = 0; r < data.length / dim; r++) {
    let s = 0;
    for (let i = 0; i < dim; i++) s += (data[r * dim + i] ?? 0) ** 2;
    const inv = 1 / Math.sqrt(s || 1);
    for (let i = 0; i < dim; i++) data[r * dim + i] = (data[r * dim + i] ?? 0) * inv;
  }
}

/** How the verification path reaches the model input: direct, or via a re-encoded tier-1 JPEG. */
export type Route = 'direct' | 'tier1-256' | 'short224';

async function decode(blob: Blob, route: Route): Promise<ImageBitmap> {
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  if (route === 'direct') return bmp;
  try {
    const long =
      route === 'tier1-256'
        ? TIER1_LONG_SIDE_PX
        : Math.max(
            fitShortSide(bmp, TIER1_SHORT_SIDE_EXPERIMENT_PX).w,
            fitShortSide(bmp, TIER1_SHORT_SIDE_EXPERIMENT_PX).h,
          );
    const jpeg = await toJpeg(drawOriented(bmp, 1, long), 0.92);
    return await createImageBitmap(jpeg);
  } finally {
    bmp.close();
  }
}

const api = {
  async load(opts: LoadOptions): Promise<LoadResult> {
    ort.env.wasm.numThreads = opts.threads;
    const t0 = performance.now();
    let bytes: Uint8Array;
    try {
      const res = await fetch(opts.url);
      if (!res.ok) throw new Error(`HTTP ${String(res.status)} for ${opts.url}`);
      bytes = new Uint8Array(await res.arrayBuffer());
    } catch (e) {
      return {
        ok: false,
        error: `E_MODEL_LOAD_FAILED: ${String(e)}`,
        fetchMs: performance.now() - t0,
      };
    }
    const fetchMs = performance.now() - t0;
    const errors: string[] = [];
    for (const ep of opts.eps) {
      const t1 = performance.now();
      try {
        if (ep === 'webgpu' && !('gpu' in navigator)) throw new Error('navigator.gpu missing');
        session = await ort.InferenceSession.create(bytes, {
          executionProviders: [ep],
          graphOptimizationLevel: opts.graphOptimizationLevel ?? 'all',
        });
        cfg = opts.preprocess;
        // CLIP exports: `image_embeds` (projected); SigLIP vision: `pooler_output` (attention-pool head).
        outputName =
          ['image_embeds', 'pooler_output'].find((n) => session?.outputNames.includes(n)) ??
          session.outputNames[0] ??
          '';
        return {
          ok: true,
          ep,
          fetchMs,
          sessionMs: performance.now() - t1,
          sizeBytes: bytes.byteLength,
          output: outputName,
          crossOriginIsolated: self.crossOriginIsolated,
        };
      } catch (e) {
        errors.push(`${ep}: ${String(e)}`);
      }
    }
    return { ok: false, error: `E_MODEL_LOAD_FAILED: ${errors.join(' | ')}`, fetchMs };
  },

  /** Embeds images (any decodable blobs), `batch` per run. Returns L2-normalized rows. */
  async embed(
    blobs: readonly Blob[],
    batch: number,
    route: Route = 'direct',
  ): Promise<EmbedResult> {
    if (!session || !cfg) throw new Error('model not loaded');
    const s = cfg.size;
    const per = 3 * s * s;
    const preprocessMs: number[] = [];
    const inferMs: number[] = [];
    const rows: Float32Array[] = [];
    let dim = 0;
    for (let start = 0; start < blobs.length; start += batch) {
      const chunk = blobs.slice(start, start + batch);
      const input = new Float32Array(chunk.length * per);
      for (const [i, blob] of chunk.entries()) {
        const t0 = performance.now();
        const bmp = await decode(blob, route);
        try {
          preprocess(bmp, cfg, input, i * per);
        } finally {
          bmp.close();
        }
        preprocessMs.push(performance.now() - t0);
      }
      const t1 = performance.now();
      const feeds = {
        [session.inputNames[0] ?? 'pixel_values']: new ort.Tensor('float32', input, [
          chunk.length,
          3,
          s,
          s,
        ]),
      };
      const out = await session.run(feeds);
      const tensor = out[outputName];
      if (!tensor) throw new Error(`missing output ${outputName}`);
      const data = Float32Array.from(toFloat32(tensor));
      const elapsed = performance.now() - t1;
      for (let i = 0; i < chunk.length; i++) inferMs.push(elapsed / chunk.length);
      dim = data.length / chunk.length;
      l2normalizeRows(data, dim);
      rows.push(data);
      tensor.dispose();
    }
    const embeddings = new Float32Array(rows.reduce((n, r) => n + r.length, 0));
    let off = 0;
    for (const r of rows) {
      embeddings.set(r, off);
      off += r.length;
    }
    return Comlink.transfer({ embeddings, dim, preprocessMs, inferMs }, [embeddings.buffer]);
  },

  async dispose(): Promise<void> {
    await session?.release();
    session = null;
  },
};

export type EmbedApi = typeof api;
Comlink.expose(api);
