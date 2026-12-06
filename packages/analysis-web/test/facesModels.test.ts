import { isAppError } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import {
  FACE_DETECTOR_FULL_RANGE,
  FACE_LANDMARKER_V1,
  type FaceModelBytes,
  faceModelIdentity,
  loadFaceModels,
  modelUrl,
} from '../src/models';
import { fakeFaceModels } from './faceHelpers';
import { MemoryCaches } from './mlHelpers';

const BASE = '/models/';

function runtimeFrom(bytes: FaceModelBytes): Promise<{ detector: string; landmarker: string }> {
  const text = new TextDecoder();
  return Promise.resolve({
    detector: text.decode(bytes.detector),
    landmarker: text.decode(bytes.landmarker),
  });
}

describe('face model specs', () => {
  it('pin the T3 MediaPipe files below mediapipe/', () => {
    expect(modelUrl(BASE, FACE_DETECTOR_FULL_RANGE.file)).toBe(
      '/models/mediapipe/blaze_face_full_range.tflite',
    );
    expect(modelUrl(BASE, FACE_LANDMARKER_V1.file)).toBe('/models/mediapipe/face_landmarker.task');
    expect(FACE_DETECTOR_FULL_RANGE.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(FACE_LANDMARKER_V1.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('loadFaceModels', () => {
  it('builds the runtime from both verified model files when they load', async () => {
    const models = await fakeFaceModels(BASE);

    const state = await loadFaceModels(runtimeFrom, {
      baseUrl: BASE,
      ...models,
      caches: new MemoryCaches(),
    });

    expect(state.status).toBe('ready');
    if (state.status !== 'ready') return;
    expect(state.runtime).toEqual({ detector: 'fake detector', landmarker: 'fake landmarker' });
    expect(state.identity).toBe(faceModelIdentity(models.detector, models.landmarker));
  });

  it('serves the models from Cache Storage on the second load', async () => {
    const models = await fakeFaceModels(BASE);
    const caches = new MemoryCaches();
    await loadFaceModels(runtimeFrom, { baseUrl: BASE, ...models, caches });

    const state = await loadFaceModels(runtimeFrom, { baseUrl: BASE, ...models, caches });

    expect(state.status).toBe('ready');
    expect(models.fetch.calls).toHaveLength(2); // only the first load fetched
  });

  it('degrades with E_MODEL_LOAD_FAILED when a model file is missing', async () => {
    // prd 3.2.6: face model failure → faces = null, warning E_MODEL_LOAD_FAILED
    const models = await fakeFaceModels('/elsewhere/');

    const state = await loadFaceModels(runtimeFrom, { baseUrl: BASE, ...models, caches: null });

    expect(state.status).toBe('degraded');
    if (state.status !== 'degraded') return;
    expect(state.error.code).toBe('E_MODEL_LOAD_FAILED');
    expect(state.error.details).toMatchObject({ reason: 'http', status: 404 });
  });

  it('degrades with an integrity failure when a model file has another sha256', async () => {
    const models = await fakeFaceModels(BASE);
    const landmarker = { ...models.landmarker, sha256: '0'.repeat(64) };

    const state = await loadFaceModels(runtimeFrom, {
      baseUrl: BASE,
      ...models,
      landmarker,
      caches: null,
    });

    expect(state.status).toBe('degraded');
    if (state.status !== 'degraded') return;
    expect(state.error.details).toMatchObject({ asset: 'face-landmarker', reason: 'integrity' });
  });

  it('degrades with reason session when the runtime (wasm) cannot be created', async () => {
    const models = await fakeFaceModels(BASE);

    const state = await loadFaceModels(() => Promise.reject(new Error('wasm 404')), {
      baseUrl: BASE,
      ...models,
      caches: null,
    });

    expect(state.status).toBe('degraded');
    if (state.status !== 'degraded') return;
    expect(state.error.code).toBe('E_MODEL_LOAD_FAILED');
    expect(state.error.details).toMatchObject({ asset: 'faces', reason: 'session' });
  });

  it('rejects with E_CANCELLED when the signal is aborted', async () => {
    const models = await fakeFaceModels(BASE);

    const error: unknown = await loadFaceModels(runtimeFrom, {
      baseUrl: BASE,
      ...models,
      caches: null,
      signal: AbortSignal.abort(),
    }).catch((e: unknown) => e);

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
  });
});
