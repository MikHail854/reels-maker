/** Loads models.json (committed metadata), prompt embeddings and aesthetic heads (all same-origin). */
import rawManifest from '../models.json';
import { ZS_LABELS, type ZsLabel } from './config';
import type {
  AestheticHead,
  EmbeddingModelInfo,
  ModelFile,
  PreprocessConfig,
  PromptSet,
} from './types';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {};
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' ? v : fallback);
const nums = (v: unknown): number[] => (Array.isArray(v) ? v.map((x) => num(x)) : []);
const triple = (v: unknown): readonly [number, number, number] => {
  const a = nums(v);
  return [a[0] ?? 0, a[1] ?? 0, a[2] ?? 0];
};

function parsePreprocess(v: unknown): PreprocessConfig {
  const p = obj(v);
  return {
    resize: str(p['resize']) === 'squash' ? 'squash' : 'shortest-edge',
    size: num(p['size'], 224),
    crop: str(p['crop']) === 'none' ? 'none' : 'center',
    mean: triple(p['mean']),
    std: triple(p['std']),
  };
}

export function embeddingModels(): EmbeddingModelInfo[] {
  const list = obj(rawManifest)['embeddingModels'];
  if (!Array.isArray(list)) return [];
  return list.map((m: unknown): EmbeddingModelInfo => {
    const o = obj(m);
    const files = obj(o['files']);
    const vision: Record<string, ModelFile> = {};
    for (const [k, f] of Object.entries(files)) {
      if (!k.startsWith('vision.')) continue;
      const fo = obj(f);
      vision[k.slice('vision.'.length)] = {
        path: str(fo['path']),
        sizeBytes: num(fo['sizeBytes']),
        sha256: str(fo['sha256']),
        source: str(fo['source']),
      };
    }
    const license = obj(o['license']);
    return {
      id: str(o['id']),
      title: str(o['title']),
      embeddingDim: num(o['embeddingDim']),
      preprocess: parsePreprocess(o['preprocess']),
      licenseSpdx: str(license['spdx']),
      licenseVerdict: str(license['verdict']),
      aestheticHead: typeof o['aestheticHead'] === 'string' ? o['aestheticHead'] : null,
      vision,
    };
  });
}

export function rejectedModels(): { id: string; title: string; verdict: string }[] {
  const list = obj(rawManifest)['rejectedModels'];
  return Array.isArray(list)
    ? list.map((m: unknown) => {
        const o = obj(m);
        return {
          id: str(o['id']),
          title: str(o['title']),
          verdict: str(obj(o['license'])['verdict']),
        };
      })
    : [];
}

/** True when the weight file is present on our origin (downloaded by tools/ml/download_models.py). */
export async function isAvailable(path: string): Promise<boolean> {
  try {
    const res = await fetch(`/${path}`, { method: 'HEAD' });
    return res.ok;
  } catch {
    return false;
  }
}

async function fetchJson(url: string): Promise<Obj | null> {
  const res = await fetch(url);
  if (!res.ok) return null;
  const data: unknown = await res.json();
  return obj(data);
}

export async function loadPrompts(modelId: string): Promise<PromptSet | null> {
  const p = await fetchJson(`/prompts/${modelId}.json`);
  if (!p) return null;
  const dim = num(p['embeddingDim']);
  const labels = (Array.isArray(p['labels']) ? p['labels'] : []).map((l) => str(l));
  if (labels.join() !== ZS_LABELS.join())
    throw new Error(`prompt labels ${labels.join()} ≠ ${ZS_LABELS.join()}`);
  const centroidObj = obj(p['labelEmbeddings']);
  const promptObj = obj(p['promptEmbeddings']);
  const centroids = new Float32Array(labels.length * dim);
  const promptRows: number[][] = [];
  const promptLabel: number[] = [];
  labels.forEach((label, li) => {
    centroids.set(nums(centroidObj[label]), li * dim);
    const rows = promptObj[label];
    if (Array.isArray(rows)) {
      for (const r of rows) {
        promptRows.push(nums(r));
        promptLabel.push(li);
      }
    }
  });
  const prompts = new Float32Array(promptRows.length * dim);
  promptRows.forEach((r, i) => prompts.set(r, i * dim));
  return {
    modelId,
    labels: labels as ZsLabel[],
    logitScale: num(p['logitScale'], 100),
    centroids,
    prompts,
    promptLabel,
    dim,
  };
}

export async function loadHead(headId: string): Promise<AestheticHead | null> {
  const h = await fetchJson(`/heads/${headId}.json`);
  if (!h) return null;
  return {
    id: str(h['id']),
    embeddingModel: str(h['embeddingModel']),
    weights: Float32Array.from(nums(h['weights'])),
    bias: num(h['bias']),
  };
}
