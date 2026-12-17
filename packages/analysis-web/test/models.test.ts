import { isAppError } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import type { MlAssetsInput } from '../src/embedding/assets';
import { NO_ML_FEATURES } from '../src/embedding/embedder';
import { l2Normalize } from '../src/embedding/scoring';
import {
  CLIP_B32_INT8,
  type EmbeddingModelSpec,
  expectedEmbeddingIdentity,
  loadEmbeddingModel,
  loadModelAsset,
  type ModelAsset,
  modelPartUrls,
  modelUrl,
  sha256Hex,
} from '../src/models';
import { fakeRuntime, inputHashVector, MemoryCaches, shippedAssets } from './mlHelpers';

const MODEL_BYTES = new TextEncoder().encode('fake onnx model').buffer;
const SHA = await sha256Hex(MODEL_BYTES);
const BASE = '/models/';
const SPEC: EmbeddingModelSpec = {
  ...CLIP_B32_INT8,
  file: 'fake/vision.onnx',
  sha256: SHA,
  sizeBytes: MODEL_BYTES.byteLength,
  partBytes: null,
};
const URL_ = modelUrl(BASE, SPEC.file);
const ASSET = { id: 'fake', url: URL_, sha256: SHA };

function serve(body: ArrayBuffer | null, status = 200): typeof fetch & { calls: number } {
  const fn = Object.assign(
    (): Promise<Response> => {
      fn.calls++;
      return Promise.resolve(new Response(body === null ? null : body.slice(0), { status }));
    },
    { calls: 0 },
  );
  return fn;
}

/** Shipped assets with the self-check bound to the fake model file. */
function assets(): MlAssetsInput {
  const a = structuredClone(shippedAssets());
  (a.selfCheck as Record<string, unknown>).visionSha256 = SHA;
  return a;
}

/** Python probe references in self-check order. */
function probeRefs(): Float32Array[] {
  const probes = (assets().selfCheck as { probes: Record<string, number[]> }).probes;
  return ['gradient', 'checker', 'stripes', 'dark', 'page'].map((n) =>
    Float32Array.from(probes[n] ?? []),
  );
}

/** Runtime that answers the 5 self-check probes correctly, then hashes inputs. */
function workingRuntime(): ReturnType<typeof fakeRuntime> {
  const refs = probeRefs();
  return fakeRuntime((input, run) => refs[run] ?? inputHashVector(input, 512));
}

async function load(
  runtime = workingRuntime(),
  fetchFn: typeof fetch = serve(MODEL_BYTES),
  extra = {},
) {
  return loadEmbeddingModel(runtime, {
    baseUrl: BASE,
    assets: assets(),
    spec: SPEC,
    fetch: fetchFn,
    caches: null,
    ...extra,
  });
}

function reasonOf(state: Awaited<ReturnType<typeof load>>): unknown {
  return state.status === 'degraded' ? state.error.details?.reason : state.status;
}

describe('loadModelAsset', () => {
  it('fetches, verifies and caches the file when the cache is empty', async () => {
    const caches = new MemoryCaches();
    const fetchFn = serve(MODEL_BYTES);

    const bytes = await loadModelAsset(ASSET, { fetch: fetchFn, caches });

    expect(await sha256Hex(bytes)).toBe(SHA);
    expect(fetchFn.calls).toBe(1);
    expect(caches.entries.has(URL_)).toBe(true);
  });

  it('serves the cached file without fetching when the cache entry is intact', async () => {
    const caches = new MemoryCaches();
    caches.entries.set(URL_, MODEL_BYTES.slice(0));
    const fetchFn = serve(null, 500);

    const bytes = await loadModelAsset(ASSET, { fetch: fetchFn, caches });

    expect(await sha256Hex(bytes)).toBe(SHA);
    expect(fetchFn.calls).toBe(0);
  });

  it('refetches and replaces the entry when the cached file is corrupt', async () => {
    const caches = new MemoryCaches();
    caches.entries.set(URL_, new Uint8Array([1, 2, 3]).buffer);
    const fetchFn = serve(MODEL_BYTES);

    await loadModelAsset(ASSET, { fetch: fetchFn, caches });

    expect(fetchFn.calls).toBe(1);
    expect(await sha256Hex(caches.entries.get(URL_) as ArrayBuffer)).toBe(SHA);
  });

  it('still returns the bytes when the cache write fails (quota)', async () => {
    const caches = new MemoryCaches();
    caches.failPut = true;

    const bytes = await loadModelAsset(ASSET, { fetch: serve(MODEL_BYTES), caches });

    expect(bytes.byteLength).toBe(MODEL_BYTES.byteLength);
  });

  it.each([
    ['http', serve(null, 404)],
    ['integrity', serve(new TextEncoder().encode('tampered').buffer)],
    ['network', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('throws E_MODEL_LOAD_FAILED (%s) when the download fails', async (reason, fetchFn) => {
    // prd 3.2.6, prd §4
    const error: unknown = await loadModelAsset(ASSET, { fetch: fetchFn, caches: null }).catch(
      (e: unknown) => e,
    );

    expect(isAppError(error) && error.code).toBe('E_MODEL_LOAD_FAILED');
    expect(isAppError(error) && error.details?.reason).toBe(reason);
  });

  it('throws E_CANCELLED when the signal is aborted', async () => {
    const controller = new AbortController();
    controller.abort();

    const error: unknown = await loadModelAsset(ASSET, {
      fetch: serve(MODEL_BYTES),
      caches: null,
      signal: controller.signal,
    }).catch((e: unknown) => e);

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
  });
});

/** `fetch` serving `files` by URL (404 otherwise); records the requested URLs. */
function serveFiles(files: ReadonlyMap<string, ArrayBuffer>): typeof fetch & { urls: string[] } {
  const urls: string[] = [];
  const fn = (input: RequestInfo | URL): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    urls.push(url);
    const body = files.get(url);
    return Promise.resolve(new Response(body ? body.slice(0) : null, { status: body ? 200 : 404 }));
  };
  return Object.assign(fn, { urls });
}

/** `MODEL_BYTES` cut into parts of `partBytes`, keyed by part URL. */
function partFiles(partBytes: number): Map<string, ArrayBuffer> {
  const split = { sizeBytes: MODEL_BYTES.byteLength, partBytes };
  return new Map(
    modelPartUrls(URL_, split).map((url, i) => [
      url,
      MODEL_BYTES.slice(i * partBytes, (i + 1) * partBytes),
    ]),
  );
}

describe('loadModelAsset (split file)', () => {
  const PART = 4; // 'fake onnx model' = 15 bytes → parts of 4, 4, 4, 3
  const SPLIT_ASSET: ModelAsset = {
    ...ASSET,
    split: { sizeBytes: MODEL_BYTES.byteLength, partBytes: PART },
  };

  it('streams two parts at a time into the correct offsets', async () => {
    const files = partFiles(PART);
    let active = 0;
    let peak = 0;
    const fetchPart: typeof fetch = (input) => {
      const url = input instanceof Request ? input.url : input.toString();
      const bytes = new Uint8Array(files.get(url)!);
      active++;
      peak = Math.max(peak, active);
      return Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(bytes.subarray(0, 1));
              controller.enqueue(bytes.subarray(1));
            },
            pull(controller) {
              active--;
              controller.close();
            },
          }),
        ),
      );
    };
    const result = await loadModelAsset(SPLIT_ASSET, { fetch: fetchPart, caches: null });
    expect(peak).toBe(2);
    expect(result).toEqual(MODEL_BYTES);
  });

  it('names the parts <url>.part0..N-1 with the last part holding the remainder', () => {
    const urls = modelPartUrls('/m/a.onnx', { sizeBytes: 10, partBytes: 4 });

    expect(urls).toEqual(['/m/a.onnx.part0', '/m/a.onnx.part1', '/m/a.onnx.part2']);
  });

  it('joins the parts in order, verifies them and caches the whole file under the file URL', async () => {
    const caches = new MemoryCaches();
    const fetchFn = serveFiles(partFiles(PART));

    const bytes = await loadModelAsset(SPLIT_ASSET, { fetch: fetchFn, caches });

    expect(await sha256Hex(bytes)).toBe(SHA);
    expect(fetchFn.urls).toEqual([0, 1, 2, 3].map((i) => `${URL_}.part${String(i)}`));
    expect(caches.entries.has(URL_)).toBe(true);
  });

  it('throws E_MODEL_LOAD_FAILED (http) when a part is missing', async () => {
    // prd 3.2.6, prd §4
    const files = partFiles(PART);
    files.delete(`${URL_}.part2`);

    const error: unknown = await loadModelAsset(SPLIT_ASSET, {
      fetch: serveFiles(files),
      caches: null,
    }).catch((e: unknown) => e);

    expect(isAppError(error) && error.code).toBe('E_MODEL_LOAD_FAILED');
    expect(isAppError(error) && error.details?.reason).toBe('http');
  });

  it('aborts the other request on an oversized part and skips subsequent pairs', async () => {
    let calls = 0;
    let aborted = false;
    const fetchPart: typeof fetch = (_input, options) => {
      calls++;
      if (calls === 1) return Promise.resolve(new Response(new Uint8Array(PART + 1)));
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        });
      });
    };
    await expect(
      loadModelAsset(SPLIT_ASSET, { fetch: fetchPart, caches: null }),
    ).rejects.toMatchObject({ code: 'E_MODEL_LOAD_FAILED', details: { reason: 'integrity' } });
    expect(calls).toBe(2);
    expect(aborted).toBe(true);
  });

  it('throws E_MODEL_LOAD_FAILED (integrity) when a part has the wrong size (e.g. an HTML page)', async () => {
    const files = partFiles(PART);
    files.set(`${URL_}.part1`, new TextEncoder().encode('<!doctype html>').buffer);

    const error: unknown = await loadModelAsset(SPLIT_ASSET, {
      fetch: serveFiles(files),
      caches: null,
    }).catch((e: unknown) => e);

    expect(isAppError(error) && error.details?.reason).toBe('integrity');
    expect(isAppError(error) && error.details?.part).toBe(1);
  });

  it('throws E_MODEL_LOAD_FAILED (integrity) when the joined parts fail the sha256', async () => {
    const files = partFiles(PART);
    files.set(`${URL_}.part0`, new TextEncoder().encode('FAKE').buffer);

    const error: unknown = await loadModelAsset(SPLIT_ASSET, {
      fetch: serveFiles(files),
      caches: null,
    }).catch((e: unknown) => e);

    expect(isAppError(error) && error.details?.reason).toBe('integrity');
    expect(isAppError(error) && error.details?.expected).toBe(SHA);
  });

  it('loads the embedding model from parts when the spec has partBytes', async () => {
    const fetchFn = serveFiles(partFiles(PART));

    const state = await load(workingRuntime(), fetchFn, { spec: { ...SPEC, partBytes: PART } });

    expect(state.status).toBe('ready');
    expect(fetchFn.urls).toHaveLength(4);
  });
});

describe('expectedEmbeddingIdentity', () => {
  it('equals the identity of the loaded model when the assets are valid (cache key, T19)', async () => {
    const state = await load();

    expect(state.status === 'ready' && state.identity).toBe(
      expectedEmbeddingIdentity(assets(), SPEC),
    );
  });

  it('returns null when the assets are invalid', () => {
    expect(expectedEmbeddingIdentity({ ...assets(), prompts: {} }, SPEC)).toBeNull();
  });
});

describe('loadEmbeddingModel', () => {
  it('returns a ready embedder with the model identity when the self-check passes', async () => {
    const state = await load();

    expect(state.status).toBe('ready');
    if (state.status !== 'ready') return;
    expect(state.identity).toMatch(
      /^clip-b32-openai:quantized:wasm\|laion-aesthetic-v1-vit-b-32\|prompts-v3-[0-9a-f]{8}$/,
    );
    expect(state.validity.minReferenceCos).toBeCloseTo(1, 5);
    const f = await state.embedder.analyze({
      data: new Uint8ClampedArray(4 * 8 * 6).fill(90),
      width: 8,
      height: 6,
    });
    expect(f.embedding?.length).toBe(512);
    expect(f.zeroShot).not.toBeNull();
    expect(f.subject).not.toBeNull(); // prd 3.15.1
    expect(Number.isFinite(f.aesthetic)).toBe(true); // prd 3.15.1: raw LAION score
  });

  it.each([
    ['http', () => load(workingRuntime(), serve(null, 404))],
    ['integrity', () => load(workingRuntime(), serve(new Uint8Array([9]).buffer))],
    [
      'invalid-asset',
      () =>
        loadEmbeddingModel(workingRuntime(), {
          baseUrl: BASE,
          assets: { ...assets(), prompts: {} },
          spec: SPEC,
          fetch: serve(MODEL_BYTES),
          caches: null,
        }),
    ],
  ])('degrades with E_MODEL_LOAD_FAILED (%s) when loading fails', async (reason, run) => {
    // prd 3.2.6: warning, continue without embedding/zeroShot/aesthetic
    const state = await run();

    expect(state.status).toBe('degraded');
    expect(state.status === 'degraded' && state.error.code).toBe('E_MODEL_LOAD_FAILED');
    expect(reasonOf(state)).toBe(reason);
  });

  it('degrades (session) when the ONNX session cannot be created', async () => {
    const runtime = {
      ...workingRuntime(),
      createSession: () => Promise.reject(new Error('no wasm')),
    };

    expect(reasonOf(await load(runtime))).toBe('session');
  });

  it('degrades (session) when the graph lacks the expected output', async () => {
    const runtime = fakeRuntime(() => new Float32Array(512), { output: 'last_hidden_state' });

    expect(reasonOf(await load(runtime))).toBe('session');
  });

  it.each([
    ['constant vectors', () => l2Normalize(Float32Array.from({ length: 512 }, (_, i) => i % 3))],
    ['NaN vectors', () => new Float32Array(512).fill(NaN)],
    [
      'diverse vectors far from the reference',
      (input: Float32Array) => inputHashVector(input, 512),
    ],
  ])(
    'degrades (self-check) and releases the session when the runtime returns %s',
    async (_, embed) => {
      const runtime = fakeRuntime(embed);

      const state = await load(runtime);

      expect(reasonOf(state)).toBe('self-check');
      expect(runtime.released).toBe(1);
    },
  );

  it('rethrows E_CANCELLED instead of degrading when the signal is aborted', async () => {
    const controller = new AbortController();
    controller.abort();

    const error: unknown = await load(workingRuntime(), serve(MODEL_BYTES), {
      signal: controller.signal,
    }).catch((e: unknown) => e);

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
  });
});

describe('Embedder.features', () => {
  it('returns null features for a non-finite embedding', async () => {
    const state = await load();
    if (state.status !== 'ready') throw state.error;

    expect(state.embedder.features(new Float32Array(512).fill(NaN))).toEqual(NO_ML_FEATURES);
  });
});

describe('Embedder.analyze', () => {
  it.each([
    ['empty', 0, 0],
    ['larger than tier 1', 257, 200],
  ])('rejects with E_INTERNAL when the image is %s', async (_, w, h) => {
    // prd 3.2.1: tier-1 input ≤ 256 px long side
    const state = await load();
    if (state.status !== 'ready') throw state.error;

    const error: unknown = await state.embedder
      .analyze({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h })
      .catch((e: unknown) => e);

    expect(isAppError(error) && error.code).toBe('E_INTERNAL');
  });

  it('returns features for a long-screenshot tier-1 image (256×8)', async () => {
    const state = await load();
    if (state.status !== 'ready') throw state.error;

    const f = await state.embedder.analyze({
      data: new Uint8ClampedArray(8 * 256 * 4),
      width: 8,
      height: 256,
    });

    expect(f.embedding?.length).toBe(512);
  });
});

describe('modelUrl', () => {
  it.each([
    ['/models/', 'a/b.onnx', '/models/a/b.onnx'],
    ['/models', '/a/b.onnx', '/models/a/b.onnx'],
    ['https://x.test/m//', 'b.onnx', 'https://x.test/m/b.onnx'],
  ])('joins %s and %s with one slash', (base, file, expected) => {
    expect(modelUrl(base, file)).toBe(expected);
  });
});
