/** In-memory session state of the spike page (features come from / go to IndexedDB). */
import { loadLabels } from './labels';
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
  readonly ep: string;
  readonly loadMs: number;
  readonly preprocessMs: readonly number[];
  readonly inferMs: readonly number[];
  readonly cached: number;
};

export type VerifyResult = {
  model: string;
  variant: string;
  image: string;
  direct: number;
  viaTier1: number;
  viaShort224: number;
  pythonZs: string;
  oursZs: string;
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
  warnings: [] as string[],
  bench: {
    embed: [] as EmbedBenchResult[],
    faces: [] as FaceBenchResult[],
    verify: [] as VerifyResult[],
    env: {} as Record<string, unknown>,
  },
  labels: loadLabels(),
  /** Incremented on every Analyze run; part of every derived-data cache key (tier-1 mode may change). */
  runId: 0,
};

export function modelKeys(): ModelKey[] {
  return [...state.emb.keys()];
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
