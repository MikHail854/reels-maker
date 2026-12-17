/**
 * API of the embedding worker (`embed.worker.ts`), separated from the worker entry so it can be
 * tested in Node with an injected runtime. Receives decoded, upright tier-1 images (≤ 256 px long
 * side, prd 3.2.1) — it never decodes files (HEIC/video posters are decoded by the orchestrator, T8).
 *
 * Nothing here throws across the worker boundary: results carry serialized AppErrors.
 */
import {
  type AppError,
  type SerializedAppError,
  serializeAppError,
  toAppError,
} from '@trip-pack/core';

import { openClipCache } from './cache';
import type { MlAssetsInput } from './embedding/assets';
import {
  assertTier1Image,
  type MlFeatures,
  NO_ML_FEATURES,
  type OrtRuntime,
} from './embedding/embedder';
import { PixelCache } from './embedding/pixelCache';
import type { RgbaPixels } from './embedding/preprocess';
import { createPixelReader } from './pixelReader';
import {
  type EmbeddingModelSpec,
  type EmbeddingModelState,
  loadEmbeddingModel,
  type ModelAssetLoaderOptions,
  modelLoadFailed,
} from './models';

/** Worker init payload (structured-cloneable). */
export type EmbedWorkerInit = {
  /** Optional shared analysis DB for exact decoded pixel matches. */
  readonly pixelCacheDb?: string;
  /** URL prefix of the model files, e.g. `/models/` (same origin). */
  readonly baseUrl: string;
  /** Parsed `@trip-pack/assets/ml/{prompts,aesthetic-head,selfcheck}.json`. */
  readonly assets: MlAssetsInput;
  /** Where ORT finds its `.wasm` files (same origin); default: ORT's own resolution. */
  readonly wasmPaths?: string;
};

/** Result of {@link EmbedWorkerApi.init}. */
export type EmbedInitResult =
  | { readonly status: 'ready'; readonly identity: string; readonly threads: number }
  | { readonly status: 'degraded'; readonly error: SerializedAppError };

/** A decoded, upright tier-1 image. */
export type EmbedInput = ImageBitmap | RgbaPixels;

/** Result of {@link EmbedWorkerApi.analyze}. */
export type EmbedResult =
  | {
      readonly ok: true;
      readonly features: MlFeatures;
      readonly cacheHit?: boolean;
      readonly timing?: { waitMs: number; busyMs: number; modelMs: number };
      /**
       * Set when inference failed: `E_MODEL_LOAD_FAILED` (reason `runtime`). The features are null
       * and every later call returns null features with the same warning (prd 3.2.6).
       */
      readonly warning?: SerializedAppError;
    }
  | { readonly ok: false; readonly error: SerializedAppError };

/** Embedding worker API (exposed with Comlink). */
export type EmbedWorkerApi = {
  /** Loads the model once (later calls return the first result). Never rejects. */
  init(init: EmbedWorkerInit): Promise<EmbedInitResult>;
  /**
   * Tier-1 ML features (prd 3.2.1). Takes ownership of `input`: a bitmap is closed on every path.
   * Degraded model → all-null features (prd 3.2.6). An inference failure degrades the worker for
   * the rest of the run (the ORT WASM heap is not trusted after it) and is reported as `warning`.
   * Only an invalid input (caller bug) yields `ok: false` (`E_INTERNAL`).
   */
  analyze(input: EmbedInput): Promise<EmbedResult>;
  /** Releases the ONNX session. */
  dispose(): Promise<void>;
};

/** Dependencies of {@link createEmbedWorkerApi}. */
export type EmbedWorkerDeps = {
  createRuntime(init: EmbedWorkerInit): OrtRuntime;
  /** Reads a bitmap's pixels; default: draw onto an `OffscreenCanvas`. */
  readonly toPixels?: (bitmap: ImageBitmap) => RgbaPixels;
  /** fetch / Cache Storage overrides (tests). */
  readonly loader?: Omit<ModelAssetLoaderOptions, 'signal'>;
  /** Model override (tests); default: the shipped `CLIP_B32_INT8`. */
  readonly spec?: EmbeddingModelSpec;
};

type Loaded = { readonly model: EmbeddingModelState; readonly threads: number };

function degradedResult(warning: AppError): EmbedResult {
  return { ok: true, features: NO_ML_FEATURES, warning: serializeAppError(warning) };
}

function isBitmap(input: EmbedInput): input is ImageBitmap {
  return typeof ImageBitmap !== 'undefined' && input instanceof ImageBitmap;
}

/** Pixels of an upright bitmap at its own size (no resampling: preprocessing resizes). */
export const bitmapPixels = createPixelReader();

/** Builds the worker API around an injected ONNX runtime. */
export function createEmbedWorkerApi(deps: EmbedWorkerDeps): EmbedWorkerApi {
  const toPixels = deps.toPixels ?? bitmapPixels;
  let state: Promise<Loaded> | null = null;
  let cache: PixelCache | null = null;
  /** Set by the first inference failure; the model is not used again (prd 3.2.6). */
  let broken: AppError | null = null;

  const load = async (init: EmbedWorkerInit): Promise<Loaded> => {
    try {
      const runtime = deps.createRuntime(init);
      const model = await loadEmbeddingModel(runtime, {
        ...deps.loader,
        baseUrl: init.baseUrl,
        assets: init.assets,
        ...(deps.spec ? { spec: deps.spec } : {}),
      });
      // Self-check always uses the actual runtime, even on a fully cached trip.
      if (model.status === 'ready' && init.pixelCacheDb) {
        const tag = [model.identity, model.embedder.spec.sha256, runtime.threads].join('|');
        const storage = await openClipCache(tag, init.pixelCacheDb).catch(() => null);
        if (storage) cache = new PixelCache(storage);
      }
      return { model, threads: runtime.threads };
    } catch (error) {
      // Runtime construction failed (e.g. ORT wasm missing): same degraded mode (prd 3.2.6).
      const failure = modelLoadFailed('embedding', 'session', 'runtime failed', { cause: error });
      return { model: { status: 'degraded', error: failure }, threads: 0 };
    }
  };

  return {
    async init(init) {
      state ??= load(init);
      const { model, threads } = await state;
      return model.status === 'ready'
        ? { status: 'ready', identity: model.identity, threads }
        : { status: 'degraded', error: serializeAppError(model.error) };
    },

    async analyze(input) {
      try {
        if (state === null) throw new Error('analyze() before init()');
        const { model } = await state;
        if (model.status === 'degraded') return { ok: true, features: NO_ML_FEATURES };
        if (broken !== null) return degradedResult(broken);
        const pixels = isBitmap(input) ? toPixels(input) : input;
        assertTier1Image(pixels);
        try {
          const timing = { waitMs: 0, busyMs: 0, modelMs: 0 };
          const infer = () => model.embedder.embed(pixels, timing);
          if (!cache) return { ok: true, features: model.embedder.features(await infer()), timing };
          const { vector, hit } = await cache.embed(pixels, model.embedder.spec.dim, infer);
          return {
            ok: true,
            features: model.embedder.features(vector),
            cacheHit: hit,
            ...(hit ? {} : { timing }),
          };
        } catch (cause) {
          broken = modelLoadFailed(model.embedder.spec.id, 'runtime', 'inference failed', {
            cause,
          });
          return degradedResult(broken);
        }
      } catch (error) {
        return { ok: false, error: serializeAppError(toAppError(error, 'Embedding failed')) };
      } finally {
        if (isBitmap(input)) input.close();
      }
    },

    async dispose() {
      const loaded = await state;
      cache?.close();
      cache = null;
      state = null;
      if (loaded?.model.status === 'ready') await loaded.model.embedder.release();
    },
  };
}
