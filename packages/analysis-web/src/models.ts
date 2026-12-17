/**
 * ML model files: lazy load + Cache Storage + integrity check, and the degraded mode of a failed
 * model (prd 3.2.6, prd §4 `E_MODEL_LOAD_FAILED`: warning, the run continues without the model).
 *
 * - Model files are static, same-origin assets (cross-origin isolation, reels-media-pipeline §6):
 *   the app serves them under a base URL (e.g. `/models/`, fetched into `apps/web/public/models/`
 *   by `tools/ml/install_app_models.py`) and injects it. No user data is ever sent.
 * - {@link loadModelAsset} is generic (embedding model now, face models in T14): Cache Storage hit
 *   → sha256 check → else fetch → sha256 check → cache. Any failure → `E_MODEL_LOAD_FAILED`.
 * - Files larger than the static host's per-file limit (Cloudflare Pages: 25 MiB, T22) are served
 *   split into `<file>.part0..N-1` ({@link ModelSplit}); the loader fetches the parts into one
 *   preallocated buffer and verifies the sha256 of the whole file. The split is done by
 *   `tools/ml/install_app_models.py`, so dev, preview and the deployed site share one layout.
 * - {@link loadEmbeddingModel} adds the ONNX session and the load-time self-check; any failure gives
 *   a `degraded` state (embedding / zeroShot / aesthetic = null for every item, prd 3.2.6).
 */
import { AppError, type ErrorDetails, isAppError } from '@trip-pack/core';

import { type MlAssets, type MlAssetsInput, parseMlAssets } from './embedding/assets';
import { MODEL_CACHE_NAME, MODEL_PART_BYTES } from './embedding/constants';
import { Embedder, type OrtRuntime } from './embedding/embedder';
import type { PreprocessConfig } from './embedding/preprocess';
import { PROBE_NAMES, probeImage } from './embedding/probes';
import { checkEmbeddingValidity, type EmbeddingValidity } from './embedding/validity';

/** A downloadable model file. */
export type ModelAsset = {
  /** Short id for diagnostics (`details.asset`). */
  readonly id: string;
  readonly url: string;
  /** Expected sha256 of the file (lowercase hex). */
  readonly sha256: string;
  /** Served as numbered parts instead of one file (see {@link ModelSplit}). */
  readonly split?: ModelSplit;
};

/**
 * A model file served as `<url>.part0`, `<url>.part1`, … : every part is `partBytes` long except
 * the last one (the remainder). Concatenated, they are the original file of `sizeBytes`.
 */
export type ModelSplit = {
  readonly sizeBytes: number;
  readonly partBytes: number;
};

/** URLs of the parts of a split file, in order (see {@link ModelSplit}). */
export function modelPartUrls(url: string, split: ModelSplit): string[] {
  const count = Math.ceil(split.sizeBytes / split.partBytes);
  return Array.from({ length: count }, (_, i) => `${url}.part${String(i)}`);
}

/** Subset of `Cache` used here (the real one is assignable). */
export type CacheLike = {
  match(url: string): Promise<Response | undefined>;
  put(url: string, response: Response): Promise<void>;
  delete(url: string): Promise<boolean>;
};

/** Subset of `CacheStorage` used here (the real one is assignable). */
export type CacheStorageLike = { open(name: string): Promise<CacheLike> };

/** Options of {@link loadModelAsset}. */
export type ModelAssetLoaderOptions = {
  /** Default: global `fetch`. */
  readonly fetch?: typeof fetch;
  /** Default: global `caches` when present; `null` disables caching. */
  readonly caches?: CacheStorageLike | null;
  /** Default: {@link MODEL_CACHE_NAME}. */
  readonly cacheName?: string;
  readonly signal?: AbortSignal | undefined;
};

/** Why a model failed to load (`details.reason` of `E_MODEL_LOAD_FAILED`). */
export type ModelLoadFailure =
  | 'network'
  | 'http'
  | 'integrity'
  | 'invalid-asset'
  | 'session'
  | 'self-check'
  /** Inference failed mid-run: the model is dropped for the rest of the run (prd 3.2.6). */
  | 'runtime';

/** `E_MODEL_LOAD_FAILED` (prd §4: warning, degraded) for `assetId`. */
export function modelLoadFailed(
  assetId: string,
  reason: ModelLoadFailure,
  message: string,
  options: { readonly details?: ErrorDetails; readonly cause?: unknown } = {},
): AppError {
  return new AppError('E_MODEL_LOAD_FAILED', `${assetId}: ${message}`, {
    details: { asset: assetId, reason, ...options.details },
    ...('cause' in options ? { cause: options.cause } : {}),
  });
}

function cancelled(): AppError {
  return new AppError('E_CANCELLED', 'Model load cancelled');
}

/** A function, not an inline check: the flag changes across awaits (no TS narrowing). */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** Lowercase hex sha256 of `bytes`. */
export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function openCache(options: ModelAssetLoaderOptions): Promise<CacheLike | null> {
  const storage =
    options.caches !== undefined
      ? options.caches
      : ((globalThis as { caches?: CacheStorageLike }).caches ?? null);
  if (storage === null) return null;
  try {
    return await storage.open(options.cacheName ?? MODEL_CACHE_NAME);
  } catch {
    return null; // Cache Storage unavailable (e.g. opaque origin): load without caching
  }
}

/** Cached bytes when present and intact; a corrupt entry is deleted. */
async function fromCache(cache: CacheLike, asset: ModelAsset): Promise<ArrayBuffer | null> {
  try {
    const hit = await cache.match(asset.url);
    if (hit === undefined) return null;
    const bytes = await hit.arrayBuffer();
    if ((await sha256Hex(bytes)) === asset.sha256) return bytes;
    await cache.delete(asset.url);
  } catch {
    // unreadable cache entry: fall through to the network
  }
  return null;
}

/** Body of one same-origin GET; `E_MODEL_LOAD_FAILED` (http | network) on failure. */
async function fetchBody<T>(
  assetId: string,
  url: string,
  options: ModelAssetLoaderOptions,
  read: (response: Response) => Promise<T>,
): Promise<T> {
  const fetchFn = options.fetch ?? fetch;
  try {
    const response = await fetchFn(url, options.signal ? { signal: options.signal } : {});
    if (!response.ok) {
      throw modelLoadFailed(assetId, 'http', `HTTP ${String(response.status)}`, {
        details: { status: response.status, url },
      });
    }
    return await read(response);
  } catch (error) {
    if (isAborted(options.signal)) throw cancelled();
    if (isAppError(error)) throw error;
    throw modelLoadFailed(assetId, 'network', 'fetch failed', { cause: error });
  }
}

/** Stream two parts at a time into disjoint ranges, then verify the whole model. */
async function fetchParts(
  asset: ModelAsset,
  split: ModelSplit,
  options: ModelAssetLoaderOptions,
): Promise<ArrayBuffer> {
  const whole = new Uint8Array(split.sizeBytes);
  const urls = modelPartUrls(asset.url, split);
  const controller = new AbortController();
  const abort = () => controller.abort();
  const request = { ...options, signal: controller.signal };
  const readPart = async (url: string, index: number) => {
    const offset = index * split.partBytes;
    const expected = Math.min(split.partBytes, split.sizeBytes - offset);
    await fetchBody(asset.id, url, request, async (response) => {
      const reader = response.body?.getReader();
      let actual = 0;
      if (reader) {
        try {
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            if (controller.signal.aborted) throw cancelled();
            actual += chunk.value.length;
            if (actual > expected) break;
            whole.set(chunk.value, offset + actual - chunk.value.length);
          }
        } finally {
          if (actual > expected || controller.signal.aborted)
            void reader.cancel().catch(() => undefined);
          reader.releaseLock();
        }
      } else {
        const part = await response.arrayBuffer();
        actual = part.byteLength;
        if (actual === expected) whole.set(new Uint8Array(part), offset);
      }
      if (actual !== expected)
        throw modelLoadFailed(asset.id, 'integrity', `part ${String(index)} has a wrong size`, {
          details: { part: index, expected, actual },
        });
    });
  };
  options.signal?.addEventListener('abort', abort);
  try {
    for (let i = 0; i < urls.length; i += 2) {
      if (isAborted(options.signal)) throw cancelled();
      await Promise.all(urls.slice(i, i + 2).map((url, j) => readPart(url, i + j)));
    }
  } catch (error) {
    abort();
    throw error;
  } finally {
    options.signal?.removeEventListener('abort', abort);
  }
  return whole.buffer;
}

async function fromNetwork(
  asset: ModelAsset,
  options: ModelAssetLoaderOptions,
): Promise<ArrayBuffer> {
  const bytes = asset.split
    ? await fetchParts(asset, asset.split, options)
    : await fetchBody(asset.id, asset.url, options, (response) => response.arrayBuffer());
  const actual = await sha256Hex(bytes);
  if (actual !== asset.sha256) {
    throw modelLoadFailed(asset.id, 'integrity', 'sha256 mismatch', {
      details: { expected: asset.sha256, actual },
    });
  }
  return bytes;
}

/**
 * Bytes of a model file: from Cache Storage when present and intact, else fetched (as parts when
 * `asset.split` is set), verified and cached under `asset.url`. A failing cache write (quota) is ignored: the bytes are still returned.
 *
 * @throws AppError `E_MODEL_LOAD_FAILED` (`details.reason`: network | http | integrity),
 *   `E_CANCELLED` when `signal` aborts
 */
export async function loadModelAsset(
  asset: ModelAsset,
  options: ModelAssetLoaderOptions = {},
): Promise<ArrayBuffer> {
  if (isAborted(options.signal)) throw cancelled();
  const cache = await openCache(options);
  const cached = cache ? await fromCache(cache, asset) : null;
  if (cached !== null) return cached;
  const bytes = await fromNetwork(asset, options);
  if (isAborted(options.signal)) throw cancelled();
  try {
    await cache?.put(asset.url, new Response(bytes)); // Response copies the bytes
  } catch {
    // quota / unavailable: keep going without caching
  }
  return bytes;
}

/** An image-embedding model (one graph file + its preprocessing). */
export type EmbeddingModelSpec = {
  readonly id: string;
  /** Precision variant; int8 and fp16 embeddings are not interchangeable (T3). */
  readonly variant: string;
  /** Path below the model base URL. */
  readonly file: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  /**
   * Part size when the file is served split (`<file>.part<i>`, {@link ModelSplit}); null = one
   * file. Must match the split made by `tools/ml/install_app_models.py`.
   */
  readonly partBytes: number | null;
  /** Embedding dimension D. */
  readonly dim: number;
  readonly inputName: string;
  readonly outputName: string;
  readonly preprocess: PreprocessConfig;
};

/**
 * The shipped model (T3 decision 2026-12-06, planning §3): OpenAI CLIP ViT-B/32, int8
 * (`quantized`), WASM. Source/licence/hashes: `packages/assets/ml/models.md`.
 */
export const CLIP_B32_INT8: EmbeddingModelSpec = {
  id: 'clip-b32-openai',
  variant: 'quantized',
  file: 'clip-b32-openai/vision.quantized.onnx',
  sha256: '583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299',
  sizeBytes: 89_117_001,
  partBytes: MODEL_PART_BYTES, // 89 MB > the 25 MiB per-file limit of Cloudflare Pages (T22)
  dim: 512,
  inputName: 'pixel_values',
  outputName: 'image_embeds',
  preprocess: {
    size: 224,
    mean: [0.48145466, 0.4578275, 0.40821073],
    std: [0.26862954, 0.26130258, 0.27577711],
  },
};

/** Options of {@link loadEmbeddingModel}. */
export type EmbeddingModelOptions = ModelAssetLoaderOptions & {
  /** URL prefix the model files are served under, e.g. `/models/`. */
  readonly baseUrl: string;
  /** `@trip-pack/assets/ml/{prompts,aesthetic-head,selfcheck}.json`, parsed. */
  readonly assets: MlAssetsInput;
  /** Default: {@link CLIP_B32_INT8}. */
  readonly spec?: EmbeddingModelSpec;
};

/** Outcome of {@link loadEmbeddingModel}. */
export type EmbeddingModelState =
  | {
      readonly status: 'ready';
      readonly embedder: Embedder;
      /** Model identity for the analysis cache key (planning §3: model, variant, EP, head, prompts). */
      readonly identity: string;
      readonly validity: EmbeddingValidity;
    }
  | { readonly status: 'degraded'; readonly error: AppError };

/** `<base>/<file>` with exactly one slash between them. */
export function modelUrl(baseUrl: string, file: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${file.replace(/^\/+/, '')}`;
}

async function selfCheck(
  embedder: Embedder,
  references: ReadonlyMap<string, Float32Array>,
): Promise<EmbeddingValidity> {
  const vectors: Float32Array[] = [];
  for (const name of PROBE_NAMES) vectors.push(await embedder.embed(probeImage(name)));
  return checkEmbeddingValidity(
    vectors,
    PROBE_NAMES.map((n) => references.get(n) ?? new Float32Array(0)),
  );
}

async function createChecked(
  runtime: OrtRuntime,
  options: EmbeddingModelOptions,
  spec: EmbeddingModelSpec,
): Promise<Extract<EmbeddingModelState, { status: 'ready' }>> {
  const assets = parseMlAssets(options.assets, spec);
  const asset: ModelAsset = {
    id: spec.id,
    url: modelUrl(options.baseUrl, spec.file),
    sha256: spec.sha256,
    ...(spec.partBytes === null
      ? {}
      : { split: { sizeBytes: spec.sizeBytes, partBytes: spec.partBytes } }),
  };
  const bytes = await loadModelAsset(asset, options);
  let embedder: Embedder;
  try {
    embedder = await Embedder.create(runtime, new Uint8Array(bytes), spec, assets);
  } catch (error) {
    if (isAppError(error)) throw error;
    throw modelLoadFailed(spec.id, 'session', 'ONNX session failed', { cause: error });
  }
  const validity = await selfCheck(embedder, assets.probes).catch(async (error: unknown) => {
    await embedder.release();
    throw error;
  });
  if (validity.degenerate) {
    await embedder.release();
    throw modelLoadFailed(
      spec.id,
      'self-check',
      `degenerate output: ${validity.reasons.join('; ')}`,
    );
  }
  const identity = embeddingIdentity(spec, runtime.executionProvider, assets);
  return { status: 'ready', embedder, identity, validity };
}

/**
 * Model identity of the embedding features for the analysis cache key (planning §3): model id,
 * variant, execution provider, aesthetic head and prompt set.
 */
export function embeddingIdentity(
  spec: EmbeddingModelSpec,
  executionProvider: string,
  assets: Pick<MlAssets, 'prompts' | 'aestheticHead'>,
): string {
  const { prompts, aestheticHead } = assets;
  return `${spec.id}:${spec.variant}:${executionProvider}|${aestheticHead.id}|prompts-v${String(prompts.version)}-${prompts.sha256.slice(0, 8)}`;
}

/** The only execution provider shipped (planning §3: WASM only). */
export const EMBEDDING_EXECUTION_PROVIDER = 'wasm';

/**
 * The identity a successfully loaded embedding model will report (see {@link embeddingIdentity}),
 * computed from the assets without loading the model: lets the orchestrator read the analysis
 * cache before (or instead of) starting the embedding worker. Null when the assets are invalid
 * (the model would degrade anyway).
 */
export function expectedEmbeddingIdentity(
  assets: MlAssetsInput,
  spec: EmbeddingModelSpec = CLIP_B32_INT8,
): string | null {
  try {
    return embeddingIdentity(spec, EMBEDDING_EXECUTION_PROVIDER, parseMlAssets(assets, spec));
  } catch {
    return null;
  }
}

/**
 * Loads the embedding model (lazy: call on first need), verifies it with the known-answer
 * self-check, and returns `ready`, or `degraded` with an `E_MODEL_LOAD_FAILED` warning when
 * anything fails — fetch, integrity, invalid assets, ONNX session, degenerate output (prd 3.2.6).
 *
 * @throws AppError `E_CANCELLED` when `signal` aborts (the only error that is not degraded)
 */
export async function loadEmbeddingModel(
  runtime: OrtRuntime,
  options: EmbeddingModelOptions,
): Promise<EmbeddingModelState> {
  const spec = options.spec ?? CLIP_B32_INT8;
  try {
    return await createChecked(runtime, options, spec);
  } catch (error) {
    if (isAppError(error) && error.code === 'E_CANCELLED') throw error;
    if (isAborted(options.signal)) throw cancelled();
    const appError =
      isAppError(error) && error.code === 'E_MODEL_LOAD_FAILED'
        ? error
        : modelLoadFailed(spec.id, 'session', 'unexpected model failure', { cause: error });
    return { status: 'degraded', error: appError };
  }
}

// ---------------------------------------------------------------------------------------------
// Face models (T14; prd 3.2.2, 3.2.6)
// ---------------------------------------------------------------------------------------------

/** A MediaPipe face model file. */
export type FaceModelSpec = {
  readonly id: string;
  /** Path below the model base URL. */
  readonly file: string;
  readonly sha256: string;
  readonly sizeBytes: number;
};

/**
 * MediaPipe Face Detector, BlazeFace **full-range**, float16 v1 (Apache-2.0): count + boxes.
 * Not the T3 short-range model: on the T14 fixtures short-range found 0 of 6 faces in group shots at
 * 512 px (its 128 px input makes them ≈ 8 px), full-range (192 px input, faces within ≈ 5 m) found
 * 6 of 6, at ≈ 10 ms instead of ≈ 4 ms per image. Source/licence: `packages/assets/ml/models.md`.
 */
export const FACE_DETECTOR_FULL_RANGE: FaceModelSpec = {
  id: 'blaze-face-full-range',
  file: 'mediapipe/blaze_face_full_range.tflite',
  sha256: '3698b18f063835bc609069ef052228fbe86d9c9a6dc8dcb7c7c2d69aed2b181b',
  sizeBytes: 1_083_786,
};

/**
 * MediaPipe Face Landmarker, float16 v1 (Apache-2.0): 52 blendshapes → smile / eyesOpen.
 * Source/licence: `packages/assets/ml/models.md`.
 */
export const FACE_LANDMARKER_V1: FaceModelSpec = {
  id: 'face-landmarker',
  file: 'mediapipe/face_landmarker.task',
  sha256: '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff',
  sizeBytes: 3_758_596,
};

/** Verified bytes of both face models. */
export type FaceModelBytes = {
  readonly detector: Uint8Array;
  readonly landmarker: Uint8Array;
};

/** Options of {@link loadFaceModels}. */
export type FaceModelOptions = ModelAssetLoaderOptions & {
  /** URL prefix the model files are served under, e.g. `/models/`. */
  readonly baseUrl: string;
  /** Default: {@link FACE_DETECTOR_FULL_RANGE}. */
  readonly detector?: FaceModelSpec;
  /** Default: {@link FACE_LANDMARKER_V1}. */
  readonly landmarker?: FaceModelSpec;
};

/** Outcome of {@link loadFaceModels}. */
export type FaceModelState<R> =
  | {
      readonly status: 'ready';
      readonly runtime: R;
      /** Face model identity for the analysis cache key (T19 `modelTag`). */
      readonly identity: string;
    }
  | { readonly status: 'degraded'; readonly error: AppError };

/** `faces:<detector>@<sha8>+<landmarker>@<sha8>`. */
export function faceModelIdentity(detector: FaceModelSpec, landmarker: FaceModelSpec): string {
  const tag = (s: FaceModelSpec): string => `${s.id}@${s.sha256.slice(0, 8)}`;
  return `faces:${tag(detector)}+${tag(landmarker)}`;
}

/**
 * Loads both face models (lazy: call on first tier-2 need), verifies them (sha256) and builds the
 * runtime with `createRuntime`. Any failure — fetch, integrity, wasm/runtime init — gives
 * `degraded` with an `E_MODEL_LOAD_FAILED` warning: `faces = null` for every item, face weight 0
 * (prd 3.2.6).
 *
 * @throws AppError `E_CANCELLED` when `signal` aborts (the only error that is not degraded)
 */
export async function loadFaceModels<R>(
  createRuntime: (bytes: FaceModelBytes) => Promise<R>,
  options: FaceModelOptions,
): Promise<FaceModelState<R>> {
  const detector = options.detector ?? FACE_DETECTOR_FULL_RANGE;
  const landmarker = options.landmarker ?? FACE_LANDMARKER_V1;
  const asset = (s: FaceModelSpec): ModelAsset => ({
    id: s.id,
    url: modelUrl(options.baseUrl, s.file),
    sha256: s.sha256,
  });
  try {
    const [det, lm] = await Promise.all([
      loadModelAsset(asset(detector), options),
      loadModelAsset(asset(landmarker), options),
    ]);
    if (isAborted(options.signal)) throw cancelled();
    let runtime: R;
    try {
      runtime = await createRuntime({
        detector: new Uint8Array(det),
        landmarker: new Uint8Array(lm),
      });
    } catch (error) {
      throw modelLoadFailed('faces', 'session', 'face runtime failed', { cause: error });
    }
    return { status: 'ready', runtime, identity: faceModelIdentity(detector, landmarker) };
  } catch (error) {
    if (isAppError(error) && error.code === 'E_CANCELLED') throw error;
    if (isAborted(options.signal)) throw cancelled();
    const appError =
      isAppError(error) && error.code === 'E_MODEL_LOAD_FAILED'
        ? error
        : modelLoadFailed('faces', 'session', 'unexpected face model failure', { cause: error });
    return { status: 'degraded', error: appError };
  }
}

// ---------------------------------------------------------------------------------------------
// Face identity model (T32; prd 3.16.3)
// ---------------------------------------------------------------------------------------------

/** An ONNX face identity model (aligned 112×112 crop → embedding). */
export type FaceIdentityModelSpec = {
  readonly id: string;
  /** Precision variant (part of the model tag: embeddings of variants are not interchangeable). */
  readonly variant: string;
  /** Path below the model base URL. */
  readonly file: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  /** Part size when served split ({@link ModelSplit}); null = one file. */
  readonly partBytes: number | null;
  readonly inputName: string;
  readonly outputName: string;
  /** Embedding dimension. */
  readonly dim: number;
};

/**
 * OpenCV Zoo SFace `face_recognition_sface_2021dec`, **fp32** (Apache-2.0; T32 decision): the
 * published int8 variants give cosine 0.954 (static int8) / not runnable (block-quantised) to fp32
 * on the fixture faces, our dynamic uint8 0.979 — below the 0.98 gate. Input `data` 1×3×112×112
 * RGB 0..255, output `fc1` 128. Source/licence/hashes: `packages/assets/ml/models.md`.
 */
export const SFACE_FP32: FaceIdentityModelSpec = {
  id: 'sface-2021dec',
  variant: 'fp32',
  file: 'sface/face_recognition_sface_2021dec.onnx',
  sha256: '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79',
  sizeBytes: 38_696_353,
  partBytes: MODEL_PART_BYTES, // 38.7 MB > the 25 MiB per-file limit of Cloudflare Pages (T22)
  inputName: 'data',
  outputName: 'fc1',
  dim: 128, // prd 3.16.3
};

/** Model-tag part of the identity model when it is unavailable (identities all null). */
export const NO_FACE_IDENTITY_TAG = 'identity:none';

/** `<id>:<variant>@<sha8>`, or {@link NO_FACE_IDENTITY_TAG} for `null`. */
export function faceIdentityModelTag(spec: FaceIdentityModelSpec | null): string {
  return spec === null
    ? NO_FACE_IDENTITY_TAG
    : `${spec.id}:${spec.variant}@${spec.sha256.slice(0, 8)}`;
}

/**
 * Identity of the face features for the analysis cache key: the MediaPipe models
 * ({@link faceModelIdentity}) + the identity model tag ({@link faceIdentityModelTag}). Faces
 * analyzed without the identity model (null identities) are cached under their own tag, so they are
 * redone once the model is available.
 */
export function facesIdentity(mediapipeIdentity: string, identityTag: string): string {
  return `${mediapipeIdentity}+${identityTag}`;
}

/** Options of {@link loadFaceIdentityModel}. */
export type FaceIdentityModelOptions = ModelAssetLoaderOptions & {
  /** URL prefix the model files are served under, e.g. `/models/`. */
  readonly baseUrl: string;
  /** Default: {@link SFACE_FP32}. */
  readonly spec?: FaceIdentityModelSpec;
};

/** Outcome of {@link loadFaceIdentityModel}. */
export type FaceIdentityModelState<I> =
  | { readonly status: 'ready'; readonly identifier: I; readonly tag: string }
  | { readonly status: 'degraded'; readonly error: AppError };

/**
 * Loads the face identity model (prd 3.16.3): fetch (parts) + sha256 + `createIdentifier`. Any
 * failure gives `degraded` with an `E_MODEL_LOAD_FAILED` warning (identities null, the 3.15.3
 * rules apply unchanged).
 *
 * @throws AppError `E_CANCELLED` when `signal` aborts (the only error that is not degraded)
 */
export async function loadFaceIdentityModel<I>(
  createIdentifier: (bytes: Uint8Array) => Promise<I>,
  options: FaceIdentityModelOptions,
): Promise<FaceIdentityModelState<I>> {
  const spec = options.spec ?? SFACE_FP32;
  const asset: ModelAsset = {
    id: spec.id,
    url: modelUrl(options.baseUrl, spec.file),
    sha256: spec.sha256,
    ...(spec.partBytes === null
      ? {}
      : { split: { sizeBytes: spec.sizeBytes, partBytes: spec.partBytes } }),
  };
  try {
    const bytes = await loadModelAsset(asset, options);
    if (isAborted(options.signal)) throw cancelled();
    let identifier: I;
    try {
      identifier = await createIdentifier(new Uint8Array(bytes));
    } catch (error) {
      if (isAppError(error) && error.code === 'E_MODEL_LOAD_FAILED') throw error;
      throw modelLoadFailed(spec.id, 'session', 'identity model session failed', { cause: error });
    }
    return { status: 'ready', identifier, tag: faceIdentityModelTag(spec) };
  } catch (error) {
    if (isAppError(error) && error.code === 'E_CANCELLED') throw error;
    if (isAborted(options.signal)) throw cancelled();
    const appError =
      isAppError(error) && error.code === 'E_MODEL_LOAD_FAILED'
        ? error
        : modelLoadFailed(spec.id, 'session', 'unexpected identity model failure', {
            cause: error,
          });
    return { status: 'degraded', error: appError };
  }
}
