/**
 * API of the face worker (`faces.worker.ts`), separated from the worker entry so it can be tested in
 * Node with an injected runtime. Receives decoded, upright tier-2 images (512 px long side,
 * prd 3.2.2) — it never decodes files (HEIC/video posters are decoded by the orchestrator, T8).
 *
 * Each pool worker loads the models lazily on its first call (`init` or `analyze`, both carry the
 * same init payload) and keeps them for its lifetime. `init` never rejects. `analyze` returns
 * `faces = null` for a bad input (that item only) and, after a failed inference, closes the models
 * and stays degraded (`faces = null` + warning for this and every later call, prd 3.2.6). Anything
 * unexpected rejects with a serialized AppError (see `rethrowForTransfer`) that the pool rebuilds.
 *
 * Identity model (prd 3.16.3), per {@link FacesWorkerInit.identityModel}: `optional` (the first
 * worker) — a load failure keeps the MediaPipe models ready, identities are null and `init` reports
 * the `E_MODEL_LOAD_FAILED` warning; `required` (later workers once the first loaded it) — a load
 * failure degrades this worker like a MediaPipe failure, so identities are never silently missing
 * under a model tag that promises them; `off` — not loaded (the first worker could not load it).
 */
import type { AppError, Faces, SerializedAppError } from '@trip-pack/core';
import { serializeAppError } from '@trip-pack/core';

import type { RgbaPixels } from './embedding/preprocess';
import {
  analyzeFaces,
  type FaceIdentifier,
  type FaceRuntime,
  type SizedImage,
} from './faces/analyzer';
import {
  type FaceIdentityModelSpec,
  faceIdentityModelTag,
  type FaceModelBytes,
  type FaceModelSpec,
  facesIdentity,
  loadFaceIdentityModel,
  loadFaceModels,
  type ModelAssetLoaderOptions,
  modelLoadFailed,
} from './models';
import { rethrowForTransfer } from './pool';

/** Worker init payload (structured-cloneable). */
export type FacesWorkerInit = {
  /** URL prefix of the model files, e.g. `/models/` (same origin). */
  readonly baseUrl: string;
  /** URL of the MediaPipe Tasks Vision wasm folder, e.g. `/models/mediapipe/wasm/` (same origin). */
  readonly wasmBaseUrl: string;
  /**
   * How to treat the face identity model (prd 3.16.3, see the module doc); default `optional`. Set
   * by the face client, not by the app.
   */
  readonly identityModel?: IdentityModelMode;
};

/** See {@link FacesWorkerInit.identityModel}. */
export type IdentityModelMode = 'optional' | 'required' | 'off';

/** Result of {@link FacesWorkerApi.init}. */
export type FacesInitResult =
  | {
      readonly status: 'ready';
      /** Face feature identity incl. the identity model tag (cache key). */
      readonly identity: string;
      /** `E_MODEL_LOAD_FAILED` of the identity model when it is unavailable (identities null). */
      readonly identityWarning: SerializedAppError | null;
    }
  | { readonly status: 'degraded'; readonly error: SerializedAppError };

/** A decoded, upright tier-2 image. */
export type FacesInput = ImageBitmap | RgbaPixels;

/** Result of {@link FacesWorkerApi.analyze}. */
export type FacesAnalysis = {
  /** null when this worker's face models are unavailable (prd 3.2.6) or the input was invalid. */
  readonly faces: Faces | null;
  /** `E_MODEL_LOAD_FAILED` of this worker when degraded, else null (also for an invalid input). */
  readonly warning: SerializedAppError | null;
};

/** Face worker API (exposed with Comlink). */
export type FacesWorkerApi = {
  /** Loads the models once (later calls return the first result). Never rejects. */
  init(init: FacesWorkerInit): Promise<FacesInitResult>;
  /**
   * Faces of a tier-2 image (prd 2.2, 3.2.2); loads the models first if needed. Takes ownership of
   * `input`: a bitmap is closed on every path.
   */
  analyze(input: FacesInput, init: FacesWorkerInit): Promise<FacesAnalysis>;
  /** Frees the models. */
  dispose(): Promise<void>;
};

/** Dependencies of {@link createFacesWorkerApi}; `Img` is the runtime's image type. */
export type FacesWorkerDeps<Img extends SizedImage> = {
  createRuntime(init: FacesWorkerInit, bytes: FaceModelBytes): Promise<FaceRuntime<Img>>;
  /** The identity model from its verified bytes (prd 3.16.3). */
  createIdentifier(init: FacesWorkerInit, bytes: Uint8Array): Promise<FaceIdentifier<Img>>;
  /** The runtime image of an input (a bitmap as is, pixels on a canvas). */
  toImage(input: FacesInput): Img;
  /** fetch / Cache Storage overrides (tests). */
  readonly loader?: Omit<ModelAssetLoaderOptions, 'signal'>;
  /** Model overrides (tests). */
  readonly detector?: FaceModelSpec;
  readonly landmarker?: FaceModelSpec;
  readonly identityModel?: FaceIdentityModelSpec;
};

/** Models of one worker. */
type WorkerModels<Img extends SizedImage> =
  | {
      readonly status: 'ready';
      readonly runtime: FaceRuntime<Img>;
      /** null when the identity model is unavailable or off (identities null). */
      readonly identifier: FaceIdentifier<Img> | null;
      readonly identity: string;
      readonly identityWarning: AppError | null;
    }
  | { readonly status: 'degraded'; readonly error: AppError };

function closeModels<Img extends SizedImage>(models: WorkerModels<Img>): void {
  if (models.status !== 'ready') return;
  models.runtime.close();
  models.identifier?.close();
}

function isBitmap(input: FacesInput): input is ImageBitmap {
  return typeof ImageBitmap !== 'undefined' && input instanceof ImageBitmap;
}

/** Builds the worker API around an injected face runtime. */
export function createFacesWorkerApi<Img extends SizedImage>(
  deps: FacesWorkerDeps<Img>,
): FacesWorkerApi {
  let state: Promise<WorkerModels<Img>> | null = null;

  const loader = (init: FacesWorkerInit) => ({ ...deps.loader, baseUrl: init.baseUrl });

  /** MediaPipe models first (required), then the identity model per `init.identityModel`. */
  const loadAll = async (init: FacesWorkerInit): Promise<WorkerModels<Img>> => {
    const faces = await loadFaceModels((bytes) => deps.createRuntime(init, bytes), {
      ...loader(init),
      ...(deps.detector ? { detector: deps.detector } : {}),
      ...(deps.landmarker ? { landmarker: deps.landmarker } : {}),
    });
    if (faces.status === 'degraded') return faces;
    const mode = init.identityModel ?? 'optional';
    const without = (identityWarning: AppError | null): WorkerModels<Img> => ({
      status: 'ready',
      runtime: faces.runtime,
      identifier: null,
      identity: facesIdentity(faces.identity, faceIdentityModelTag(null)),
      identityWarning,
    });
    if (mode === 'off') return without(null);
    const id = await loadFaceIdentityModel((bytes) => deps.createIdentifier(init, bytes), {
      ...loader(init),
      ...(deps.identityModel ? { spec: deps.identityModel } : {}),
    });
    if (id.status === 'ready') {
      return {
        status: 'ready',
        runtime: faces.runtime,
        identifier: id.identifier,
        identity: facesIdentity(faces.identity, id.tag),
        identityWarning: null,
      };
    }
    if (mode === 'optional') return without(id.error);
    faces.runtime.close(); // required: this worker must not produce identity-less faces
    // Its items get faces = null: a faces warning, not an identity-only one (UI text).
    const error = modelLoadFailed('faces', 'session', 'identity model failed in a pool worker', {
      cause: id.error,
    });
    return { status: 'degraded', error };
  };

  const load = async (init: FacesWorkerInit): Promise<WorkerModels<Img>> => {
    try {
      return await loadAll(init);
    } catch (error) {
      // Only E_CANCELLED escapes the loaders, and no signal is passed here: defensive.
      return {
        status: 'degraded',
        error: modelLoadFailed('faces', 'session', 'face models failed', { cause: error }),
      };
    }
  };

  const loaded = (init: FacesWorkerInit): Promise<WorkerModels<Img>> => (state ??= load(init));

  return {
    async init(init) {
      const model = await loaded(init);
      if (model.status === 'degraded') {
        return { status: 'degraded', error: serializeAppError(model.error) };
      }
      const { identityWarning } = model;
      return {
        status: 'ready',
        identity: model.identity,
        identityWarning: identityWarning === null ? null : serializeAppError(identityWarning),
      };
    },

    async analyze(input, init) {
      try {
        const model = await loaded(init);
        if (model.status === 'degraded') {
          return { faces: null, warning: serializeAppError(model.error) };
        }
        let image: Img;
        try {
          image = deps.toImage(input);
        } catch {
          return { faces: null, warning: null }; // bad input: this item only, models stay ready
        }
        // A closed / zero-size bitmap is bad input too, not a model failure (T14 review).
        if (!(image.width > 0 && image.height > 0)) return { faces: null, warning: null };
        try {
          const faces = await analyzeFaces(model.runtime, image, model.identifier);
          return { faces, warning: null };
        } catch (cause) {
          // A failed inference may leave MediaPipe / ORT in a broken state: this worker stays
          // degraded (an identity failure too: faces without identities must not be cached under
          // a tag that promises them).
          const error = modelLoadFailed('faces', 'runtime', 'face inference failed', { cause });
          state = Promise.resolve<WorkerModels<Img>>({ status: 'degraded', error });
          closeModels(model);
          return { faces: null, warning: serializeAppError(error) };
        }
      } catch (error) {
        return rethrowForTransfer(error);
      } finally {
        if (isBitmap(input)) input.close();
      }
    },

    async dispose() {
      const model = await state;
      state = null;
      if (model) closeModels(model);
    },
  };
}
