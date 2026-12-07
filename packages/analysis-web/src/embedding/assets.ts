/**
 * Parsing of the small ML assets shipped in `@trip-pack/assets/ml/` and injected by the app
 * (analysis-web must not import the assets package, reels-conventions §1): `prompts.json`
 * (prd 3.3), `aesthetic-head.json` (prd 3.5), `selfcheck.json` (load-time self-check).
 * They are untrusted input, so they are validated with zod and checked against the model spec.
 */
import {
  AppError,
  SUBJECT_LABELS,
  type SubjectLabel,
  ZERO_SHOT_LABELS,
  type ZeroShotLabel,
} from '@trip-pack/core';
import { z } from 'zod';

import type { EmbeddingModelSpec } from '../models';
import { ZERO_SHOT_LOGIT_SCALE } from './constants';
import { PROBE_HEIGHT_PX, PROBE_NAMES, PROBE_WIDTH_PX, type ProbeName } from './probes';
import type { AestheticHead, AestheticPromptSet, PromptSet, SubjectSet } from './scoring';

/** The ML assets as handed over by the app (parsed JSON, any shape until validated). */
export type MlAssetsInput = {
  readonly prompts: unknown;
  readonly aestheticHead: unknown;
  readonly selfCheck: unknown;
};

/** Validated ML assets. */
export type MlAssets = {
  readonly prompts: PromptSet;
  readonly aestheticHead: AestheticHead;
  /** Python reference embedding of each probe (L2-normalized). */
  readonly probes: ReadonlyMap<ProbeName, Float32Array>;
};

const vector = z.array(z.number().finite());

const promptsSchema = z.object({
  modelId: z.string(),
  embeddingDim: z.number().int().positive(),
  logitScale: z.number(),
  labels: z.array(z.enum(ZERO_SHOT_LABELS)),
  labelEmbeddings: z.record(z.string(), vector),
  subjectLabels: z.array(z.enum(SUBJECT_LABELS)),
  subjectEmbeddings: z.record(z.string(), vector),
  aestheticPrompts: z.object({ good: z.array(z.string()), bad: z.array(z.string()) }),
  aestheticEmbeddings: z.object({ good: z.array(vector), bad: z.array(vector) }),
  promptsVersion: z.number().int(),
  promptsSha256: z.string().regex(/^[0-9a-f]{64}$/),
});

const headSchema = z.object({
  id: z.string(),
  embeddingModel: z.string(),
  inputDim: z.number().int().positive(),
  /** The LAION head was trained on L2-normalized embeddings, which is what we feed it (prd 3.5). */
  normalizeInput: z.literal(true),
  weights: vector,
  bias: z.number().finite(),
});

const selfCheckSchema = z.object({
  modelId: z.string(),
  variant: z.string(),
  visionSha256: z.string(),
  probeSize: z.tuple([z.number(), z.number()]),
  probes: z.record(z.string(), vector),
});

function invalid(message: string): AppError {
  return new AppError('E_MODEL_LOAD_FAILED', message, {
    details: { asset: 'ml-assets', reason: 'invalid-asset' },
  });
}

function check(ok: boolean, message: string): void {
  if (!ok) throw invalid(message);
}

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const r = schema.safeParse(value);
  if (!r.success) throw invalid(`${what}: ${r.error.message}`);
  return r.data;
}

/** Label-major centroid matrix of `labels` from `embeddings`, each of `dim` values. */
function centroidMatrix(
  labels: ReadonlyArray<string>,
  embeddings: Readonly<Record<string, ReadonlyArray<number>>>,
  dim: number,
  what: string,
): Float32Array {
  const centroids = new Float32Array(labels.length * dim);
  labels.forEach((label, li) => {
    const v = embeddings[label];
    check(
      v?.length === dim,
      `prompts.json: ${what} ${label} embedding must have ${String(dim)} values`,
    );
    centroids.set(v ?? [], li * dim);
  });
  return centroids;
}

/** Subject set (prd 3.15.1): labels must be exactly {@link SUBJECT_LABELS}, in that order. */
function parseSubjects(p: z.infer<typeof promptsSchema>, spec: EmbeddingModelSpec): SubjectSet {
  const labels: ReadonlyArray<SubjectLabel> = p.subjectLabels;
  check(
    labels.length === SUBJECT_LABELS.length && labels.every((l, i) => l === SUBJECT_LABELS[i]),
    `prompts.json subjectLabels must be exactly ${SUBJECT_LABELS.join(', ')}`,
  );
  return {
    labels,
    logitScale: p.logitScale,
    centroids: centroidMatrix(labels, p.subjectEmbeddings, spec.dim, 'subject'),
    dim: spec.dim,
  };
}

/**
 * Aesthetic prompt sets (prd 3.16.4): at least one good and one bad prompt, one vector of `dim`
 * values per prompt.
 */
function parseAesthetic(
  p: z.infer<typeof promptsSchema>,
  spec: EmbeddingModelSpec,
): AestheticPromptSet {
  const { good, bad } = p.aestheticEmbeddings;
  check(
    good.length > 0 && bad.length > 0,
    'prompts.json needs good and bad aesthetic prompts (prd 3.16.4)',
  );
  check(
    good.length === p.aestheticPrompts.good.length && bad.length === p.aestheticPrompts.bad.length,
    'prompts.json: one aesthetic embedding per aesthetic prompt',
  );
  const rows = [...good, ...bad];
  const vectors = new Float32Array(rows.length * spec.dim);
  rows.forEach((v, i) => {
    check(
      v.length === spec.dim,
      `prompts.json: aesthetic embedding must have ${String(spec.dim)} values`,
    );
    vectors.set(v, i * spec.dim);
  });
  return {
    logitScale: p.logitScale,
    vectors,
    goodCount: good.length,
    badCount: bad.length,
    dim: spec.dim,
  };
}

function parsePrompts(value: unknown, spec: EmbeddingModelSpec): PromptSet {
  const p = parse(promptsSchema, value, 'prompts.json');
  check(p.modelId === spec.id, `prompts.json is for ${p.modelId}, not ${spec.id}`);
  check(p.embeddingDim === spec.dim, `prompts.json dim ${String(p.embeddingDim)}`);
  check(p.logitScale === ZERO_SHOT_LOGIT_SCALE, 'prompts.json logit scale must be 100 (prd 3.3)');
  // prd 3.3: every label stays in the softmax.
  const labels: ZeroShotLabel[] = [...new Set(p.labels)];
  check(
    labels.length === p.labels.length && labels.length === ZERO_SHOT_LABELS.length,
    `prompts.json labels must be exactly ${ZERO_SHOT_LABELS.join(', ')}`,
  );
  const centroids = centroidMatrix(labels, p.labelEmbeddings, spec.dim, 'label');
  return {
    modelId: p.modelId,
    labels,
    logitScale: p.logitScale,
    centroids,
    dim: spec.dim,
    subjects: parseSubjects(p, spec),
    aesthetic: parseAesthetic(p, spec),
    version: p.promptsVersion,
    sha256: p.promptsSha256,
  };
}

function parseHead(value: unknown, spec: EmbeddingModelSpec): AestheticHead {
  const h = parse(headSchema, value, 'aesthetic-head.json');
  check(h.embeddingModel === spec.id, `aesthetic head is for ${h.embeddingModel}, not ${spec.id}`);
  check(
    h.inputDim === spec.dim && h.weights.length === spec.dim,
    `aesthetic head must have ${String(spec.dim)} weights`,
  );
  return {
    id: h.id,
    embeddingModel: h.embeddingModel,
    weights: Float32Array.from(h.weights),
    bias: h.bias,
  };
}

function parseSelfCheck(value: unknown, spec: EmbeddingModelSpec): Map<ProbeName, Float32Array> {
  const s = parse(selfCheckSchema, value, 'selfcheck.json');
  check(
    s.modelId === spec.id && s.variant === spec.variant && s.visionSha256 === spec.sha256,
    `selfcheck.json is for ${s.modelId}:${s.variant}, not this model file`,
  );
  check(
    s.probeSize[0] === PROBE_WIDTH_PX && s.probeSize[1] === PROBE_HEIGHT_PX,
    'selfcheck.json probe size mismatch',
  );
  const probes = new Map<ProbeName, Float32Array>();
  for (const name of PROBE_NAMES) {
    const v = s.probes[name];
    check(v?.length === spec.dim, `selfcheck.json: probe ${name} missing or wrong size`);
    probes.set(name, Float32Array.from(v ?? []));
  }
  return probes;
}

/**
 * Validates the injected ML assets against `spec`.
 *
 * @throws AppError `E_MODEL_LOAD_FAILED` (`details.reason = 'invalid-asset'`) on any shape or
 *   consistency problem
 */
export function parseMlAssets(input: MlAssetsInput, spec: EmbeddingModelSpec): MlAssets {
  return {
    prompts: parsePrompts(input.prompts, spec),
    aestheticHead: parseHead(input.aestheticHead, spec),
    probes: parseSelfCheck(input.selfCheck, spec),
  };
}
