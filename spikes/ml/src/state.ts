/** In-memory session state of the spike page (features come from / go to IndexedDB). */
import { loadLabels } from './labels';
import type { Validity } from './validity';
import type {
  AestheticHead,
  EmbedBenchResult,
  EmbeddingModelInfo,
  FaceBenchResult,
  ItemError,
  ItemRecord,
  PromptSet,
} from './types';

export type ModelKey = `${string}:${string}`; // `${modelId}:${variant}`

export type EmbedRunInfo = {
  /** EP that produced the vectors (also part of the embedding cache key). */
  readonly ep: string;
  /** EP order requested in the UI, e.g. `webgpu→wasm`. */
  readonly requestedEps: string;
  /** true when WebGPU was requested but removed: its numerics are wrong (pipeline.effectiveEps). */
  readonly blockedWebGpu: boolean;
  readonly threads: number;
  readonly loadMs: number;
  readonly preprocessMs: readonly number[];
  readonly inferMs: readonly number[];
  readonly cached: number;
};

export type VerifyResult = {
  model: string;
  variant: string;
  ep: string;
  image: string;
  direct: number;
  viaTier1: number;
  viaShort224: number;
  pythonZs: string;
  oursZs: string;
};

/** Parameters of the speed run that produced a bench row (rows accumulate across runs). */
export type BenchRunParams = {
  /** index into `state.bench.runs` */
  run: number;
  source: string;
  n: number;
  batch: number;
};

export const state = {
  models: [] as (EmbeddingModelInfo & { available: Record<string, boolean> })[],
  prompts: new Map<string, PromptSet>(),
  heads: new Map<string, AestheticHead>(),
  /** id → picked File (this session only; needed for face benchmarks on real photos). */
  files: new Map<string, File>(),
  items: [] as ItemRecord[],
  errors: [] as ItemError[],
  skippedOther: 0,
  /** Ignored OS sidecars (AppleDouble `._*`, .DS_Store). */
  skippedSystem: 0,
  emb: new Map<ModelKey, Map<string, Float32Array>>(),
  embRuns: new Map<ModelKey, EmbedRunInfo>(),
  /** Embedding-validity self-check per model:variant of the last run (validity.ts). */
  validity: new Map<ModelKey, Validity>(),
  warnings: [] as string[],
  bench: {
    embed: [] as (EmbedBenchResult & BenchRunParams)[],
    faces: [] as (FaceBenchResult & BenchRunParams)[],
    verify: [] as (VerifyResult & BenchRunParams)[],
    /** env + parameters of the latest run (kept for scripts/bench.ts). */
    env: {} as Record<string, unknown>,
    /** env + parameters of every run in this page session, in order. */
    runs: [] as Record<string, unknown>[],
  },
  labels: loadLabels(),
  /** Incremented on every Analyze run; part of every derived-data cache key (tier-1 mode may change). */
  runId: 0,
};

export function modelKeys(): ModelKey[] {
  return [...state.emb.keys()];
}

/** First model whose embeddings passed the validity self-check; 'none' (dHash only) otherwise. */
export function defaultModelKey(): ModelKey | 'none' {
  return modelKeys().find((k) => state.validity.get(k)?.degenerate !== true) ?? 'none';
}

/** Embedding select label: marks models that failed the validity self-check. */
export function modelLabel(k: ModelKey): string {
  const v = state.validity.get(k);
  const ep = state.embRuns.get(k)?.ep;
  return `${k}${ep ? ` @${ep}` : ''}${v?.degenerate ? ' — DEGENERATE (испорчена), не использовать' : ''}`;
}

const thumbUrls = new Map<string, string>();

/** Object URL of the tier-1 JPEG (revoked by `revokeThumbs`). */
export function thumbUrl(item: ItemRecord): string {
  let url = thumbUrls.get(item.id);
  if (!url) {
    url = URL.createObjectURL(item.tier1);
    thumbUrls.set(item.id, url);
  }
  return url;
}

export function revokeThumbs(): void {
  for (const url of thumbUrls.values()) URL.revokeObjectURL(url);
  thumbUrls.clear();
}
