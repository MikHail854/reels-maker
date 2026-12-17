/**
 * Image embedding + zero-shot + aesthetic of one tier-1 image (prd 3.2.1, 3.3, 3.5) on an ONNX
 * Runtime session. The runtime is injected ({@link OrtRuntime}) so the same code runs in the worker
 * (`onnxruntime-web/wasm`), in Node tests (real weights) and with fakes (degraded-mode tests).
 * WASM EP only: the WebGPU EP of ORT Web 1.31.1 returns wrong embeddings (planning §3).
 */
import type { SubjectScores, ZeroShotScores } from '@trip-pack/core';
import { AppError } from '@trip-pack/core';
import { TIER1_MAX_LONG_SIDE_PX } from '@trip-pack/media-web';
import type * as OrtWeb from 'onnxruntime-web';

import type { EmbeddingModelSpec } from '../models';
import type { MlAssets } from './assets';
import { EMBED_WASM_THREADS, EMBED_WASM_THREADS_LARGE } from './constants';
import { inputLength, preprocessInto, type RgbaPixels } from './preprocess';
import {
  aestheticPromptScore,
  aestheticScore,
  l2Normalize,
  subjectScores,
  zeroShot,
} from './scoring';

/** ML features of one item (prd 2.2); all null in degraded mode (prd 3.2.6). */
export type MlFeatures = {
  /** L2-normalized embedding (dimension D). */
  readonly embedding: Float32Array | null;
  readonly zeroShot: ZeroShotScores | null;
  /** Subject softmax (prd 3.15.1). */
  readonly subject: SubjectScores | null;
  /** Raw LAION aesthetic score, ≈ 1..10 (prd 3.15.1). */
  readonly aesthetic: number | null;
  /** Prompt aesthetic 0..1 (prd 3.16.4). */
  readonly aestheticPrompt: number | null;
};

/** Features of an item when the embedding model is unavailable (prd 3.2.6). */
export const NO_ML_FEATURES: MlFeatures = Object.freeze({
  embedding: null,
  zeroShot: null,
  subject: null,
  aesthetic: null,
  aestheticPrompt: null,
});

/** Tensor shape used here (ORT `Tensor` is assignable). */
export type OrtTensorLike = {
  readonly type: string;
  readonly data: unknown;
  readonly dims: ReadonlyArray<number>;
  dispose?(): void;
};

/** Session shape used here (ORT `InferenceSession` is wrapped by {@link ortWasmRuntime}). */
export type OrtSessionLike = {
  readonly inputNames: ReadonlyArray<string>;
  readonly outputNames: ReadonlyArray<string>;
  run(
    feeds: Readonly<Record<string, OrtTensorLike>>,
  ): Promise<Readonly<Record<string, OrtTensorLike>>>;
  release(): Promise<void>;
};

/** ONNX runtime facade. */
export type OrtRuntime = {
  /** Execution provider, part of the model identity (planning §3). */
  readonly executionProvider: 'wasm';
  readonly threads: number;
  createSession(model: Uint8Array): Promise<OrtSessionLike>;
  createTensor(data: Float32Array, dims: ReadonlyArray<number>): OrtTensorLike;
};

/** Options of {@link ortWasmRuntime}. */
export type OrtWasmOptions = {
  /** `self.crossOriginIsolated`: without it WASM threads (SharedArrayBuffer) are unavailable. */
  readonly crossOriginIsolated: boolean;
  /** `navigator.hardwareConcurrency`. */
  readonly hardwareConcurrency?: number | undefined;
  /** Where ORT finds its `.wasm` files (same origin); default: ORT's own resolution. */
  readonly wasmPaths?: string | undefined;
  /** Session log severity (0 verbose … 4 fatal); default: ORT's (2, warnings). */
  readonly sessionLogSeverity?: 0 | 1 | 2 | 3 | 4 | undefined;
};

/** Use the larger pool only when the rest of the pipeline retains at least as many cores. */
export function wasmThreads(options: OrtWasmOptions): number {
  if (!options.crossOriginIsolated) return 1;
  const cores = options.hardwareConcurrency ?? 1;
  if (!Number.isFinite(cores)) return 1;
  if (cores >= 2 * EMBED_WASM_THREADS_LARGE) return EMBED_WASM_THREADS_LARGE;
  return Math.max(1, Math.min(EMBED_WASM_THREADS, Math.floor(cores)));
}

/**
 * Wraps an `onnxruntime-web` module as a WASM-only {@link OrtRuntime}. ORT fixes the thread count
 * at the first session, so use one runtime per worker.
 */
export function ortWasmRuntime(ort: typeof OrtWeb, options: OrtWasmOptions): OrtRuntime {
  const threads = wasmThreads(options);
  ort.env.wasm.numThreads = threads;
  ort.env.wasm.proxy = false; // already inside a worker
  if (options.wasmPaths !== undefined) ort.env.wasm.wasmPaths = options.wasmPaths;
  return {
    executionProvider: 'wasm',
    threads,
    async createSession(model) {
      const session = await ort.InferenceSession.create(model, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
        ...(options.sessionLogSeverity === undefined
          ? {}
          : { logSeverityLevel: options.sessionLogSeverity }),
      });
      return {
        inputNames: session.inputNames,
        outputNames: session.outputNames,
        // Feeds are tensors made by createTensor below, i.e. real ort.Tensor instances.
        run: (feeds) => session.run(feeds as OrtWeb.InferenceSession.FeedsType),
        release: () => session.release(),
      };
    },
    createTensor: (data, dims) => new ort.Tensor('float32', data, [...dims]),
  };
}

function halfToFloat(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const f = h & 0x3ff;
  if (e === 0) return s * 2 ** -14 * (f / 1024);
  if (e === 31) return f ? NaN : s * Infinity;
  return s * 2 ** (e - 15) * (1 + f / 1024);
}

function toFloats(t: OrtTensorLike): ArrayLike<number> {
  if (t.data instanceof Float32Array) return t.data;
  if (t.type === 'float16' && t.data instanceof Uint16Array)
    return Float32Array.from(t.data, halfToFloat);
  if (
    ArrayBuffer.isView(t.data) &&
    !(t.data instanceof DataView) &&
    !(t.data instanceof BigInt64Array) &&
    !(t.data instanceof BigUint64Array)
  ) {
    return t.data as unknown as ArrayLike<number>;
  }
  throw new AppError('E_INTERNAL', `Unsupported embedding tensor type ${t.type}`);
}

/**
 * Checks that `image` is a non-empty tier-1 image: long side ≤ `TIER1_MAX_LONG_SIDE_PX` (prd 3.2.1).
 * Any aspect ratio is allowed (long screenshots give e.g. 11×256). Anything else is a caller bug.
 *
 * @throws AppError `E_INTERNAL`
 */
export function assertTier1Image(image: RgbaPixels): void {
  const long = Math.max(image.width, image.height);
  if (
    Math.min(image.width, image.height) < 1 ||
    image.data.length < image.width * image.height * 4
  ) {
    throw new AppError('E_INTERNAL', 'Empty image passed to the embedder');
  }
  if (long > TIER1_MAX_LONG_SIDE_PX) {
    throw new AppError('E_INTERNAL', 'Embedder input is not a tier-1 image', {
      details: { widthPx: image.width, heightPx: image.height },
    });
  }
}

/** Embeds tier-1 images with one ONNX session. Runs are serialized (one session, one input). */
export class Embedder {
  private queue: Promise<unknown> = Promise.resolve();
  private input: Float32Array | undefined;

  private constructor(
    private readonly runtime: OrtRuntime,
    private readonly session: OrtSessionLike,
    readonly spec: EmbeddingModelSpec,
    readonly assets: MlAssets,
  ) {}

  /**
   * Creates the session and checks the graph's input/output names.
   *
   * @throws AppError `E_MODEL_LOAD_FAILED` for a graph without the expected input/output; whatever
   *   the runtime throws otherwise (the caller maps it to `E_MODEL_LOAD_FAILED`)
   */
  static async create(
    runtime: OrtRuntime,
    model: Uint8Array,
    spec: EmbeddingModelSpec,
    assets: MlAssets,
  ): Promise<Embedder> {
    const session = await runtime.createSession(model);
    if (
      !session.inputNames.includes(spec.inputName) ||
      !session.outputNames.includes(spec.outputName)
    ) {
      await session.release();
      throw new AppError(
        'E_MODEL_LOAD_FAILED',
        `${spec.id}: graph lacks ${spec.inputName} → ${spec.outputName}`,
        {
          details: { asset: spec.id, reason: 'session' },
        },
      );
    }
    return new Embedder(runtime, session, spec, assets);
  }

  /** L2-normalized embedding of upright RGBA pixels (may contain NaN if the runtime is broken). */
  embed(
    image: RgbaPixels,
    timing?: { waitMs: number; busyMs: number; modelMs: number },
  ): Promise<Float32Array> {
    const queued = performance.now();
    const run = this.queue.then(async () => {
      const start = performance.now();
      if (timing) timing.waitMs = start - queued;
      try {
        return await this.run(image, timing);
      } finally {
        if (timing) timing.busyMs = performance.now() - start;
      }
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async run(image: RgbaPixels, timing?: { modelMs: number }): Promise<Float32Array> {
    assertTier1Image(image);
    const { size } = this.spec.preprocess;
    // The queue serializes inference and tensor disposal. Replace a detached buffer if needed.
    const length = inputLength(this.spec.preprocess);
    if (this.input?.length !== length) this.input = new Float32Array(length);
    const input = this.input;
    preprocessInto(image, this.spec.preprocess, input);
    const tensor = this.runtime.createTensor(input, [1, 3, size, size]);
    try {
      const start = performance.now();
      const out = await this.session.run({ [this.spec.inputName]: tensor });
      if (timing) timing.modelMs = performance.now() - start;
      const result = out[this.spec.outputName];
      if (result === undefined)
        throw new AppError('E_INTERNAL', `Missing output ${this.spec.outputName}`);
      try {
        return l2Normalize(toFloats(result));
      } finally {
        result.dispose?.();
      }
    } finally {
      tensor.dispose?.();
      // An idle session may be reused briefly. Do not retain the last normalized photo.
      if (input.length) input.fill(0);
    }
  }

  /**
   * zeroShot (prd 3.3), subject (prd 3.15.1), raw aesthetic (prd 3.5, 3.15.1) and prompt
   * aesthetic (prd 3.16.4) of an embedding;
   * all null for a non-finite one.
   */
  features(embedding: Float32Array): MlFeatures {
    if (embedding.length !== this.spec.dim || !embedding.every(Number.isFinite))
      return NO_ML_FEATURES;
    return {
      embedding,
      zeroShot: zeroShot(embedding, this.assets.prompts),
      subject: subjectScores(embedding, this.assets.prompts.subjects),
      aesthetic: aestheticScore(embedding, this.assets.aestheticHead),
      aestheticPrompt: aestheticPromptScore(embedding, this.assets.prompts.aesthetic),
    };
  }

  /** Tier-1 ML features of upright RGBA pixels (prd 3.2.1). */
  async analyze(image: RgbaPixels): Promise<MlFeatures> {
    return this.features(await this.embed(image));
  }

  /** Releases the ONNX session. */
  async release(): Promise<void> {
    await this.queue;
    await this.session.release();
  }
}
