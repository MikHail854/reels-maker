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
 */
import type { Faces, SerializedAppError } from '@trip-pack/core';
import { serializeAppError } from '@trip-pack/core';

import type { RgbaPixels } from './embedding/preprocess';
import { analyzeFaces, type FaceRuntime, type SizedImage } from './faces/analyzer';
import {
  type FaceModelBytes,
  type FaceModelSpec,
  type FaceModelState,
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
};

/** Result of {@link FacesWorkerApi.init}. */
export type FacesInitResult =
  | { readonly status: 'ready'; readonly identity: string }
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
  /** The runtime image of an input (a bitmap as is, pixels on a canvas). */
  toImage(input: FacesInput): Img;
  /** fetch / Cache Storage overrides (tests). */
  readonly loader?: Omit<ModelAssetLoaderOptions, 'signal'>;
  /** Model overrides (tests). */
  readonly detector?: FaceModelSpec;
  readonly landmarker?: FaceModelSpec;
};

function isBitmap(input: FacesInput): input is ImageBitmap {
  return typeof ImageBitmap !== 'undefined' && input instanceof ImageBitmap;
}

/** Builds the worker API around an injected face runtime. */
export function createFacesWorkerApi<Img extends SizedImage>(
  deps: FacesWorkerDeps<Img>,
): FacesWorkerApi {
  let state: Promise<FaceModelState<FaceRuntime<Img>>> | null = null;

  const load = async (init: FacesWorkerInit): Promise<FaceModelState<FaceRuntime<Img>>> => {
    try {
      return await loadFaceModels((bytes) => deps.createRuntime(init, bytes), {
        ...deps.loader,
        baseUrl: init.baseUrl,
        ...(deps.detector ? { detector: deps.detector } : {}),
        ...(deps.landmarker ? { landmarker: deps.landmarker } : {}),
      });
    } catch (error) {
      // Only E_CANCELLED escapes loadFaceModels, and no signal is passed here: defensive.
      return {
        status: 'degraded',
        error: modelLoadFailed('faces', 'session', 'face models failed', { cause: error }),
      };
    }
  };

  const loaded = (init: FacesWorkerInit): Promise<FaceModelState<FaceRuntime<Img>>> =>
    (state ??= load(init));

  return {
    async init(init) {
      const model = await loaded(init);
      return model.status === 'ready'
        ? { status: 'ready', identity: model.identity }
        : { status: 'degraded', error: serializeAppError(model.error) };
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
          return { faces: analyzeFaces(model.runtime, image), warning: null };
        } catch (cause) {
          // A failed inference may leave MediaPipe in a broken state: this worker stays degraded.
          const error = modelLoadFailed('faces', 'runtime', 'face inference failed', { cause });
          state = Promise.resolve<FaceModelState<FaceRuntime<Img>>>({ status: 'degraded', error });
          model.runtime.close();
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
      if (model?.status === 'ready') model.runtime.close();
    },
  };
}
