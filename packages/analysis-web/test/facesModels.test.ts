import { isAppError } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import { MODEL_PART_BYTES } from '../src/embedding/constants';
import {
  FACE_DETECTOR_FULL_RANGE,
  FACE_LANDMARKER_V1,
  faceIdentityModelTag,
  type FaceModelBytes,
  faceModelIdentity,
  facesIdentity,
  loadFaceIdentityModel,
  loadFaceModels,
  modelPartUrls,
  modelUrl,
  NO_FACE_IDENTITY_TAG,
  SFACE_FP32,
  sha256Hex,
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

describe('face identity model spec', () => {
  it('pins the OpenCV Zoo SFace fp32 file below sface/, served as two 24 MiB parts', () => {
    // prd 3.16.3; T22 part mechanism (38.7 MB > the 25 MiB per-file limit)
    expect(modelUrl(BASE, SFACE_FP32.file)).toBe(
      '/models/sface/face_recognition_sface_2021dec.onnx',
    );
    expect(SFACE_FP32.sha256).toBe(
      '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79',
    );
    expect(SFACE_FP32.partBytes).toBe(MODEL_PART_BYTES);
    const split = { sizeBytes: SFACE_FP32.sizeBytes, partBytes: MODEL_PART_BYTES };
    expect(modelPartUrls(modelUrl(BASE, SFACE_FP32.file), split)).toHaveLength(2);
    expect(SFACE_FP32.dim).toBe(128);
  });

  it('tags the face features with the identity model, or identity:none without it', () => {
    const mediapipe = faceModelIdentity(FACE_DETECTOR_FULL_RANGE, FACE_LANDMARKER_V1);

    expect(facesIdentity(mediapipe, faceIdentityModelTag(SFACE_FP32))).toBe(
      `${mediapipe}+sface-2021dec:fp32@0ba9fbfa`,
    );
    expect(facesIdentity(mediapipe, faceIdentityModelTag(null))).toBe(
      `${mediapipe}+${NO_FACE_IDENTITY_TAG}`,
    );
  });
});

describe('loadFaceIdentityModel', () => {
  const decode = (bytes: Uint8Array) => Promise.resolve(new TextDecoder().decode(bytes));

  it('builds the identifier from the verified model file when it loads', async () => {
    const models = await fakeFaceModels(BASE);

    const state = await loadFaceIdentityModel(decode, {
      baseUrl: BASE,
      spec: models.identityModel,
      fetch: models.fetch,
      caches: null,
    });

    expect(state).toEqual({
      status: 'ready',
      identifier: 'fake identity model',
      tag: faceIdentityModelTag(models.identityModel),
    });
  });

  it('fetches the numbered parts when the file is served split', async () => {
    const bytes = new TextEncoder().encode('0123456789');
    const sha256 = await sha256Hex(bytes.buffer);
    const spec = { ...SFACE_FP32, sha256, sizeBytes: 10, partBytes: 4 };
    const fetched: string[] = [];
    const fetchParts = (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      fetched.push(url);
      const index = Number(url.slice(url.lastIndexOf('.part') + 5));
      return Promise.resolve(new Response(bytes.slice(index * 4, index * 4 + 4)));
    };

    const state = await loadFaceIdentityModel(decode, {
      baseUrl: BASE,
      spec,
      fetch: fetchParts,
      caches: null,
    });

    expect(state.status).toBe('ready');
    expect(fetched).toEqual([0, 1, 2].map((i) => `${modelUrl(BASE, spec.file)}.part${String(i)}`));
  });

  it('degrades with E_MODEL_LOAD_FAILED when the model file is missing', async () => {
    // prd 3.16.3: identity model load failure → warning, identities null
    const models = await fakeFaceModels('/elsewhere/');

    const state = await loadFaceIdentityModel(decode, {
      baseUrl: BASE,
      spec: models.identityModel,
      fetch: models.fetch,
      caches: null,
    });

    expect(state.status).toBe('degraded');
    if (state.status !== 'degraded') return;
    expect(state.error.code).toBe('E_MODEL_LOAD_FAILED');
    expect(state.error.details).toMatchObject({ asset: 'sface-2021dec', reason: 'http' });
  });

  it('degrades with an integrity failure when the file has another sha256', async () => {
    const models = await fakeFaceModels(BASE);

    const state = await loadFaceIdentityModel(decode, {
      baseUrl: BASE,
      spec: { ...models.identityModel, sha256: '0'.repeat(64) },
      fetch: models.fetch,
      caches: null,
    });

    expect(state.status === 'degraded' && state.error.details).toMatchObject({
      reason: 'integrity',
    });
  });

  it('degrades with reason session when the ONNX session cannot be created', async () => {
    const models = await fakeFaceModels(BASE);

    const state = await loadFaceIdentityModel(() => Promise.reject(new Error('bad graph')), {
      baseUrl: BASE,
      spec: models.identityModel,
      fetch: models.fetch,
      caches: null,
    });

    expect(state.status === 'degraded' && state.error.code).toBe('E_MODEL_LOAD_FAILED');
    expect(state.status === 'degraded' && state.error.details).toMatchObject({
      asset: 'sface-2021dec',
      reason: 'session',
    });
  });

  it('rejects with E_CANCELLED when the signal is aborted', async () => {
    const models = await fakeFaceModels(BASE);

    const error: unknown = await loadFaceIdentityModel(decode, {
      baseUrl: BASE,
      spec: models.identityModel,
      fetch: models.fetch,
      caches: null,
      signal: AbortSignal.abort(),
    }).catch((e: unknown) => e);

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
  });
});
