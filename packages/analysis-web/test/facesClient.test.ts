/**
 * Face worker API + main-thread client over in-process fake workers (Node has no Worker): the same
 * code paths as `faces.worker.ts`, with an injected fake face runtime and fake model files.
 */
import { type AppError, isAppError } from '@trip-pack/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RgbaPixels } from '../src/embedding/preprocess';
import type { FaceRuntime, SizedImage } from '../src/faces/analyzer';
import { type FacesClient, MAX_CONSECUTIVE_FACE_FAILURES, startFaces } from '../src/facesClient';
import { createFacesWorkerApi, type FacesWorkerDeps } from '../src/facesWorkerMain';
import type { FaceModelBytes } from '../src/models';
import {
  face,
  FakeFaceRuntime,
  fakeFaceModels,
  FakeIdentifier,
  FakeWorker,
  shapes,
} from './faceHelpers';

const BASE = '/models/';
const INIT = { baseUrl: BASE, wasmBaseUrl: '/models/mediapipe/wasm/' };
const clients: FacesClient[] = [];
const workers: FakeWorker[] = [];

afterEach(() => {
  clients.splice(0).forEach((c) => c.dispose());
  workers.splice(0).forEach((w) => w.terminate());
  vi.unstubAllGlobals();
});

function pixels(width = 64, height = 48): RgbaPixels {
  return { data: new Uint8ClampedArray(4 * width * height).fill(90), width, height };
}

/** Worker deps with working fake models and the given runtime. */
async function workingDeps(
  runtime: FaceRuntime<SizedImage> = new FakeFaceRuntime([face(16, 12, 16, 16)], () =>
    shapes(0.8, 0.2),
  ),
): Promise<FacesWorkerDeps<SizedImage>> {
  const models = await fakeFaceModels(BASE);
  return {
    createRuntime: () => Promise.resolve(runtime),
    createIdentifier: () => Promise.resolve(new FakeIdentifier()),
    toImage: (input) => input,
    detector: models.detector,
    landmarker: models.landmarker,
    identityModel: models.identityModel,
    loader: { fetch: models.fetch, caches: null },
  };
}

/** Worker deps whose model files 404. */
function missingDeps(): FacesWorkerDeps<SizedImage> {
  return {
    createRuntime: () => Promise.resolve(new FakeFaceRuntime([])),
    createIdentifier: () => Promise.resolve(new FakeIdentifier()),
    toImage: (input) => input,
    loader: { fetch: () => Promise.resolve(new Response(null, { status: 404 })), caches: null },
  };
}

function workerFactory(depsFor: (index: number) => FacesWorkerDeps<SizedImage>): () => Worker {
  return () => {
    const worker = new FakeWorker(createFacesWorkerApi(depsFor(workers.length)));
    workers.push(worker);
    return worker as unknown as Worker;
  };
}

async function start(
  depsFor: (index: number) => FacesWorkerDeps<SizedImage>,
  size = 1,
): Promise<FacesClient> {
  const client = await startFaces({ init: INIT, size, createWorker: workerFactory(depsFor) });
  clients.push(client);
  return client;
}

async function rejection(promise: Promise<unknown>): Promise<AppError> {
  const error: unknown = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (!isAppError(error)) throw new Error(`expected an AppError, got ${String(error)}`);
  return error;
}

describe('startFaces', () => {
  it('returns faces of a tier-2 image when the models load', async () => {
    const deps = await workingDeps();
    const client = await start(() => deps);
    const input = pixels();

    const faces = await client.analyze(input);

    expect(client.status).toBe('ready');
    expect(client.identity).toMatch(/^faces:blaze-face-full-range@/);
    expect(client.warning).toBeNull();
    expect(faces).toMatchObject({ count: 1, boxes: [{ x: 0.25, y: 0.25, w: 0.25 }] });
    expect(faces?.smile).toBeCloseTo(0.8);
    expect(faces?.eyesOpen).toBeCloseTo(0.8);
    expect(input.data.byteLength).toBe(0); // transferred, not copied
  });

  it('degrades to faces = null with an E_MODEL_LOAD_FAILED warning when a model is missing', async () => {
    // prd 3.2.6: face model failure → faces = null (face weight 0), warning
    const client = await start(missingDeps);

    const faces = await client.analyze(pixels());

    expect(client.status).toBe('degraded');
    expect(client.identity).toBeNull();
    expect(client.warning?.code).toBe('E_MODEL_LOAD_FAILED');
    expect(faces).toBeNull();
    expect(workers[0]?.terminated).toBe(true);
  });

  it('degrades when the worker crashes while loading', async () => {
    const deps = await workingDeps();
    const createWorker = workerFactory(() => ({
      ...deps,
      createRuntime: () => new Promise<never>(() => undefined), // hangs until the crash
    }));
    const started = startFaces({ init: INIT, size: 1, createWorker });
    await vi.waitFor(() => expect(workers).toHaveLength(1));

    workers[0]?.crash();
    const client = await started;
    clients.push(client);

    expect(client.status).toBe('degraded');
    expect(client.warning?.code).toBe('E_MODEL_LOAD_FAILED');
  });

  it('rejects with E_CANCELLED when the start signal is already aborted', async () => {
    const deps = await workingDeps();

    const error = await rejection(
      startFaces({
        init: INIT,
        size: 1,
        createWorker: workerFactory(() => deps),
        signal: AbortSignal.abort(),
      }),
    );

    expect(error.code).toBe('E_CANCELLED');
    expect(workers).toHaveLength(0);
  });

  it('returns null and records the warning when a later pool worker cannot load the models', async () => {
    const deps = await workingDeps();
    const client = await start((i) => (i === 0 ? deps : missingDeps()), 2);

    const [first, second] = await Promise.all([client.analyze(pixels()), client.analyze(pixels())]);

    expect(workers).toHaveLength(2);
    expect(first?.count).toBe(1);
    expect(second).toBeNull();
    expect(client.warning?.code).toBe('E_MODEL_LOAD_FAILED');
  });
});

describe('FacesClient.analyze', () => {
  it('rejects with E_CANCELLED when the signal is already aborted', async () => {
    const client = await start(await workingDeps().then((d) => () => d));

    const error = await rejection(client.analyze(pixels(), AbortSignal.abort()));

    expect(error.code).toBe('E_CANCELLED');
  });

  it('rejects with E_CANCELLED after dispose and terminates the workers', async () => {
    const deps = await workingDeps();
    const client = await start(() => deps);

    client.dispose();
    const error = await rejection(client.analyze(pixels()));

    expect(error.code).toBe('E_CANCELLED');
    expect(workers.every((w) => w.terminated)).toBe(true);
  });

  it('rejects with E_CANCELLED after dispose of a degraded client', async () => {
    const client = await start(missingDeps);

    client.dispose();
    const error = await rejection(client.analyze(pixels()));

    expect(error.code).toBe('E_CANCELLED');
  });

  it('degrades the worker when an inference throws and never calls the runtime again', async () => {
    // prd 3.2.6: a failed inference → faces = null + warning, the run continues
    const runtime = new FakeFaceRuntime([]);
    const detect = vi.fn(() => {
      throw new Error('graph failure');
    });
    runtime.detect = detect;
    const client = await start(await workingDeps(runtime).then((d) => () => d));
    const degraded = vi.fn();
    client.onDegraded(degraded);

    const first = await client.analyze(pixels());
    const second = await client.analyze(pixels());

    expect([first, second]).toEqual([null, null]);
    expect(detect).toHaveBeenCalledTimes(1);
    expect(runtime.closed).toBe(true);
    expect(client.status).toBe('degraded');
    expect(client.warning?.details).toMatchObject({ asset: 'faces', reason: 'runtime' });
    expect(degraded).toHaveBeenCalledTimes(1);
  });

  it('returns null for an invalid input only and stays ready', async () => {
    const deps = await workingDeps();
    let calls = 0;
    const client = await start(() => ({
      ...deps,
      toImage: (input) => {
        calls += 1;
        if (calls === 1) throw new Error('invalid RGBA pixels');
        return input;
      },
    }));

    const bad = await client.analyze(pixels());
    const good = await client.analyze(pixels());

    expect(bad).toBeNull();
    expect(good?.count).toBe(1);
    expect(client.status).toBe('ready');
    expect(client.warning).toBeNull();
  });
});

describe('faces worker input checks', () => {
  it('returns null without degrading when the image has zero size (closed bitmap)', async () => {
    const deps = await workingDeps();
    let calls = 0;
    const client = await start(() => ({
      ...deps,
      toImage: (input) => {
        calls += 1;
        return calls === 1 ? { ...input, width: 0, height: 0 } : input;
      },
    }));

    const bad = await client.analyze(pixels());
    const good = await client.analyze(pixels());

    expect(bad).toBeNull();
    expect(good?.count).toBe(1);
    expect(client.warning).toBeNull();
  });
});

/** Faces a clean scripted analysis returns. */
const CLEAN_FACES = {
  count: 1,
  boxes: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }],
  smile: 0.5,
  eyesOpen: 1,
  jawOpen: 0,
  identities: [null],
};

/** Shared script of the fake workers: `clean` > 0 → answer cleanly (and decrement), else hang. */
type Script = { calls: number; clean?: number };

/**
 * Worker API that loads instantly; `analyze` answers cleanly while `script.clean` > 0, else hangs
 * until the test crashes the worker.
 */
function hangingApi(script: Script): object {
  return {
    init: () => Promise.resolve({ status: 'ready', identity: 'faces:test', identityWarning: null }),
    analyze: () => {
      script.calls += 1;
      if ((script.clean ?? 0) > 0) {
        script.clean = (script.clean ?? 0) - 1;
        return Promise.resolve({ faces: CLEAN_FACES, warning: null });
      }
      return new Promise<never>(() => undefined);
    },
  };
}

async function startHanging(script: Script, size = 1): Promise<FacesClient> {
  const createWorker = (): Worker => {
    const worker = new FakeWorker(hangingApi(script));
    workers.push(worker);
    return worker as unknown as Worker;
  };
  const client = await startFaces({ init: INIT, size, createWorker });
  clients.push(client);
  return client;
}

/** Starts an analysis, waits until the worker runs it, crashes the worker. */
async function crashOne(client: FacesClient, counter: { calls: number }): Promise<unknown> {
  const before = counter.calls;
  const call = client.analyze(pixels());
  await vi.waitFor(() => expect(counter.calls).toBe(before + 1));
  workers[workers.length - 1]?.crash();
  return call;
}

describe('FacesClient mid-run failures', () => {
  it('returns null with a warning and notifies onDegraded once when a worker crashes', async () => {
    const counter = { calls: 0 };
    const client = await startHanging(counter);
    const degraded = vi.fn();
    client.onDegraded(degraded);

    const faces = await crashOne(client, counter);
    const again = await crashOne(client, counter);

    expect([faces, again]).toEqual([null, null]);
    expect(client.status).toBe('degraded');
    expect(client.warning?.code).toBe('E_MODEL_LOAD_FAILED');
    expect(degraded).toHaveBeenCalledTimes(1);
    expect(workers).toHaveLength(2); // the pool replaced the crashed worker
  });

  it('calls onDegraded at once when the client is already degraded', async () => {
    const client = await start(missingDeps);
    const degraded = vi.fn();

    client.onDegraded(degraded);

    expect(degraded).toHaveBeenCalledWith(client.warning);
  });

  it('shuts the pool down after 3 consecutive crashes and returns null without new workers', async () => {
    const counter = { calls: 0 };
    const client = await startHanging(counter);
    for (let i = 0; i < MAX_CONSECUTIVE_FACE_FAILURES; i++) await crashOne(client, counter);
    const spawned = workers.length;

    const later = await client.analyze(pixels());

    expect(MAX_CONSECUTIVE_FACE_FAILURES).toBe(3);
    expect(later).toBeNull();
    expect(workers).toHaveLength(spawned);
    expect(counter.calls).toBe(MAX_CONSECUTIVE_FACE_FAILURES);
    expect(workers.every((w) => w.terminated)).toBe(true);
  });
});

describe('FacesClient circuit breaker and abort', () => {
  it('resets the failure count after a clean result and keeps the workers', async () => {
    const script: Script = { calls: 0 };
    const client = await startHanging(script);
    await crashOne(client, script);
    await crashOne(client, script);
    script.clean = 1;
    const clean = await client.analyze(pixels());
    await crashOne(client, script);
    await crashOne(client, script);
    const spawned = workers.length;
    script.clean = 1;

    const next = await client.analyze(pixels());

    expect(clean).toEqual(CLEAN_FACES);
    expect(next).toEqual(CLEAN_FACES); // 4 failures in total, but never 3 in a row
    expect(workers).toHaveLength(spawned + 1); // the last crashed worker was replaced, pool alive
    expect(workers.at(-1)?.terminated).toBe(false);
  });

  it('resolves in-flight calls to null when the breaker shuts the pool down', async () => {
    const script: Script = { calls: 0 };
    const client = await startHanging(script, 2);
    const first = client.analyze(pixels());
    const pending = client.analyze(pixels());
    await vi.waitFor(() => expect(script.calls).toBe(2));
    const pendingWorker = workers[1];

    workers[0]?.crash(); // failure 1
    const crashed = [await first];
    for (let i = 1; i < MAX_CONSECUTIVE_FACE_FAILURES; i++) {
      const call = client.analyze(pixels());
      await vi.waitFor(() => expect(script.calls).toBe(2 + i));
      workers.at(-1)?.crash(); // failures 2, 3 → breaker trips
      crashed.push(await call);
    }

    await expect(pending).resolves.toBeNull();
    expect(crashed).toEqual([null, null, null]);
    expect(pendingWorker?.terminated).toBe(true);
    expect(workers.every((w) => w.terminated)).toBe(true);
  });

  it('rejects an in-flight call with E_CANCELLED on abort and terminates its worker', async () => {
    const script: Script = { calls: 0 };
    const client = await startHanging(script);
    const controller = new AbortController();
    const input = pixels();
    const call = client.analyze(input, controller.signal);
    await vi.waitFor(() => expect(script.calls).toBe(1));

    controller.abort();
    const error = await rejection(call);

    expect(error.code).toBe('E_CANCELLED');
    expect(workers[0]?.terminated).toBe(true);
    expect(input.data.byteLength).toBe(0); // the buffer went to the worker: nothing left to free
    expect(client.status).toBe('ready'); // a user abort is not a model failure
  });
});

/** Stand-in for ImageBitmap in Node (the worker API detects bitmaps with instanceof). */
class FakeBitmap {
  readonly width = 64;
  readonly height = 48;
  closed = false;
  close(): void {
    this.closed = true;
  }
}

describe('createFacesWorkerApi', () => {
  it('closes an input bitmap after analyzing it', async () => {
    vi.stubGlobal('ImageBitmap', FakeBitmap);
    const deps = await workingDeps();
    const api = createFacesWorkerApi({ ...deps, toImage: (i) => i as unknown as SizedImage });
    const bitmap = new FakeBitmap();

    const result = await api.analyze(bitmap, INIT);

    expect(result.faces?.count).toBe(1);
    expect(bitmap.closed).toBe(true);
  });

  it('closes an input bitmap when the inference fails', async () => {
    vi.stubGlobal('ImageBitmap', FakeBitmap);
    const runtime = new FakeFaceRuntime([]);
    runtime.detect = () => {
      throw new Error('graph failure');
    };
    const api = createFacesWorkerApi(await workingDeps(runtime));
    const bitmap = new FakeBitmap();

    const result = await api.analyze(bitmap, INIT);

    expect(result.faces).toBeNull();
    expect(result.warning?.code).toBe('E_MODEL_LOAD_FAILED');
    expect(bitmap.closed).toBe(true);
  });

  it('closes an input bitmap and returns faces = null when the models are unavailable', async () => {
    vi.stubGlobal('ImageBitmap', FakeBitmap);
    const api = createFacesWorkerApi(missingDeps());
    const bitmap = new FakeBitmap();

    const result = await api.analyze(bitmap, INIT);

    expect(result.faces).toBeNull();
    expect(result.warning?.code).toBe('E_MODEL_LOAD_FAILED');
    expect(bitmap.closed).toBe(true);
  });

  it('loads the models once and closes the runtime on dispose', async () => {
    const runtime = new FakeFaceRuntime([]);
    const deps = await workingDeps(runtime);
    const createRuntime = vi.fn((init: typeof INIT, bytes: FaceModelBytes) =>
      deps.createRuntime(init, bytes),
    );
    const api = createFacesWorkerApi({ ...deps, createRuntime });

    await api.init(INIT);
    await api.analyze(pixels(), INIT);
    await api.dispose();

    expect(createRuntime).toHaveBeenCalledTimes(1);
    expect(runtime.closed).toBe(true);
  });
});

describe('face identity model (prd 3.16.3)', () => {
  /** Working MediaPipe models; the identity model file is missing. */
  async function noIdentityDeps(
    runtime?: FaceRuntime<SizedImage>,
  ): Promise<FacesWorkerDeps<SizedImage>> {
    const deps = await workingDeps(runtime);
    const spec = deps.identityModel;
    if (spec === undefined) throw new Error('fake identity model missing');
    return { ...deps, identityModel: { ...spec, file: 'missing/sface.onnx' } };
  }

  it('returns faces with L2-normalised identities aligned with the boxes when the model loads', async () => {
    const client = await start(await workingDeps().then((d) => () => d));

    const faces = await client.analyze(pixels());

    expect(client.identity).toMatch(/\+sface-2021dec:fp32@[0-9a-f]{8}$/);
    expect(faces?.identities).toEqual([[1, 0, 0, 0]]);
    expect(client.warning).toBeNull();
  });

  it('keeps faces with null identities and warns when the identity model fails to load', async () => {
    // prd 3.16.3: identity model failure → E_MODEL_LOAD_FAILED (warning), identities null
    const client = await start(await noIdentityDeps().then((d) => () => d));
    const degraded = vi.fn();
    client.onDegraded(degraded);

    const faces = await client.analyze(pixels());

    expect(faces?.count).toBe(1);
    expect(faces?.smile).toBeCloseTo(0.8);
    expect(faces?.identities).toEqual([null]);
    expect(client.identity).toMatch(/\+identity:none$/);
    expect(client.warning?.code).toBe('E_MODEL_LOAD_FAILED');
    expect(client.warning?.details).toMatchObject({ asset: 'sface-2021dec' });
    expect(degraded).toHaveBeenCalledTimes(1);
  });

  it('skips the identity model in later workers when the first one could not load it', async () => {
    const working = await workingDeps();
    const createIdentifier = vi.fn(() => Promise.resolve(new FakeIdentifier()));
    const first = await noIdentityDeps();
    const client = await start((i) => (i === 0 ? first : { ...working, createIdentifier }), 2);

    const results = await Promise.all([client.analyze(pixels()), client.analyze(pixels())]);

    expect(workers).toHaveLength(2);
    expect(results.map((f) => f?.identities)).toEqual([[null], [null]]);
    expect(createIdentifier).not.toHaveBeenCalled();
  });

  it('degrades a later worker that cannot load the identity model the first one loaded', async () => {
    const [working, broken] = [await workingDeps(), await noIdentityDeps()];
    const client = await start((i) => (i === 0 ? working : broken), 2);

    const [a, b] = await Promise.all([client.analyze(pixels()), client.analyze(pixels())]);

    expect(a?.identities).toEqual([[1, 0, 0, 0]]);
    expect(b).toBeNull(); // never faces without identities under an identity-model tag
    // that worker's items lost their faces: a faces warning, not an identity-only one
    expect(client.warning?.details).toMatchObject({ asset: 'faces', reason: 'session' });
  });

  it('reports a later faces failure after an identity-only warning', async () => {
    // prd 3.16.3 + 3.2.6: the identity warning must not swallow a real faces warning
    const runtime = new FakeFaceRuntime([face(16, 12, 16, 16)], () => shapes(0.8, 0.2));
    let calls = 0;
    const detect = runtime.detect.bind(runtime);
    runtime.detect = () => {
      calls += 1;
      if (calls === 2) throw new Error('graph failure');
      return detect();
    };
    const client = await start(await noIdentityDeps(runtime).then((d) => () => d));
    const seen: AppError[] = [];
    client.onDegraded((w) => seen.push(w));

    await client.analyze(pixels());
    const identityOnly = client.warning;
    await client.analyze(pixels());

    expect(identityOnly?.details).toMatchObject({ asset: 'sface-2021dec' });
    expect(client.warning?.details).toMatchObject({ asset: 'faces', reason: 'runtime' });
    expect(seen.map((w) => w.details?.['asset'])).toEqual(['sface-2021dec', 'faces']);
  });

  it('degrades the worker and closes both models when an identity inference throws', async () => {
    const runtime = new FakeFaceRuntime([face(16, 12, 16, 16)], () => shapes(0.8, 0.2));
    const identifier = new FakeIdentifier();
    identifier.embed = () => Promise.reject(new Error('ort failure'));
    const deps = await workingDeps(runtime);
    const api = createFacesWorkerApi({
      ...deps,
      createIdentifier: () => Promise.resolve(identifier),
    });

    const result = await api.analyze(pixels(), INIT);
    const again = await api.analyze(pixels(), INIT);

    expect(result.faces).toBeNull();
    expect(result.warning?.details).toMatchObject({ asset: 'faces', reason: 'runtime' });
    expect(again.faces).toBeNull();
    expect(runtime.closed).toBe(true);
    expect(identifier.closed).toBe(true);
  });

  it('does not load the identity model when the init payload turns it off', async () => {
    const deps = await workingDeps();
    const createIdentifier = vi.fn(() => Promise.resolve(new FakeIdentifier()));
    const api = createFacesWorkerApi({ ...deps, createIdentifier });

    const init = await api.init({ ...INIT, identityModel: 'off' });
    const result = await api.analyze(pixels(), { ...INIT, identityModel: 'off' });

    expect(createIdentifier).not.toHaveBeenCalled();
    expect(init).toMatchObject({ status: 'ready', identityWarning: null });
    expect(init.status === 'ready' && init.identity).toMatch(/\+identity:none$/);
    expect(result.faces?.identities).toEqual([null]);
  });

  it('closes the identity model on dispose', async () => {
    const identifier = new FakeIdentifier();
    const deps = await workingDeps();
    const api = createFacesWorkerApi({
      ...deps,
      createIdentifier: () => Promise.resolve(identifier),
    });

    await api.init(INIT);
    await api.dispose();

    expect(identifier.closed).toBe(true);
  });
});
