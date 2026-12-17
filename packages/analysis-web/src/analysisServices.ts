/**
 * Default per-run services of {@link analyzeTrip} (prd 3.2, 3.13): the decode worker (prd 3.25.1), the
 * metrics pool (worker crash = that photo's `E_DECODE_FAILED`, T12 note), the embedding worker and
 * the face pool, each started lazily by `analyzeTrip` only when something must be analyzed.
 */
import { AppError } from '@trip-pack/core';

import { createWorkerAnalysisDecoder } from './decodeClient';
import type { AnalysisServices, MetricsService, ModelIdentities } from './analyzeTrip';
import type { MlAssetsInput } from './embedding/assets';
import { startEmbedding } from './embedClient';
import type { EmbedWorkerInit } from './embedWorkerMain';
import { startFaces } from './facesClient';
import type { FacesWorkerInit } from './facesWorkerMain';
import { createMetricsPool, measureTier1, measureTier2, type MetricsPool } from './metricsClient';
import {
  expectedEmbeddingIdentity,
  FACE_DETECTOR_FULL_RANGE,
  FACE_LANDMARKER_V1,
  faceIdentityModelTag,
  faceModelIdentity,
  facesIdentity,
  SFACE_FP32,
} from './models';
import type { PoolSizeEnv } from './pool';

/** Options of {@link createAnalysisServices}. */
export type AnalysisServicesOptions = {
  /** `createImageBitmap` decodes HEIC (media-web capabilities). */
  readonly heicNative: boolean;
  /** Embedding worker init: same-origin model base URL + the `@trip-pack/assets/ml` JSON. */
  readonly embedding: EmbedWorkerInit;
  /** Face worker init: same-origin model base URL + MediaPipe wasm folder. */
  readonly faces: FacesWorkerInit;
  /** Pool sizing inputs (default: `navigator`, prd 3.13). */
  readonly env?: PoolSizeEnv | undefined;
};

/** {@link MetricsService} over a metrics worker pool. */
export function metricsService(pool: MetricsPool): MetricsService {
  return {
    size: pool.size,
    activity: pool.activity,
    warmup: (count) => pool.warmup(count),
    tier1: (bitmap, signal) => measureTier1(pool, bitmap, signal),
    tier2: (bitmap, signal) => measureTier2(pool, bitmap, signal),
    dispose: () => pool.dispose(),
  };
}

/** Creates the services of one analysis run. */
export function createAnalysisServices(options: AnalysisServicesOptions): AnalysisServices {
  return {
    // One decode worker (prd 3.25.1); the in-thread decoder when no worker can start.
    decoder: createWorkerAnalysisDecoder({ heicNative: options.heicNative }),
    metrics: metricsService(
      createMetricsPool({
        env: options.env,
        // One bad photo crashing a worker must not abort the run (T12 note, prd 3.2.4).
        crashError: () => new AppError('E_DECODE_FAILED', 'Metrics worker crashed on this image'),
      }),
    ),
    startEmbedding: () => startEmbedding({ init: options.embedding }),
    // Each face worker initializes its own detector, landmarker and identity model.
    // Short runs can reuse the already initialized first worker while CLIP processes images.
    startFaces: (signal, photoCount) =>
      startFaces({
        init: options.faces,
        env: options.env,
        size: photoCount !== undefined && photoCount <= 64 ? 1 : undefined,
        // Bursts from concurrent HEIC decodes rarely justify another complete model stack.
        growAfter: 8,
        signal,
      }),
  };
}

/** Identities the shipped models report once loaded: the cache is read with them first. */
export function expectedModelIdentities(assets: MlAssetsInput): ModelIdentities {
  return {
    embedding: expectedEmbeddingIdentity(assets),
    faces: facesIdentity(
      faceModelIdentity(FACE_DETECTOR_FULL_RANGE, FACE_LANDMARKER_V1),
      faceIdentityModelTag(SFACE_FP32),
    ),
  };
}
