/// <reference types="node" />
/**
 * Worker API + main-thread client over a real MessageChannel with Comlink (Node has no Worker):
 * the same code paths as `embed.worker.ts`, with an injected fake ONNX runtime and fetch.
 */
import { MessageChannel, type MessagePort } from 'node:worker_threads';

import { isAppError } from '@trip-pack/core';
import * as Comlink from 'comlink';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MlAssetsInput } from '../src/embedding/assets';
import { NO_ML_FEATURES } from '../src/embedding/embedder';
import type { RgbaPixels } from '../src/embedding/preprocess';
import {
  type EmbedWorkerEndpoint,
  type EmbeddingClient,
  embeddingStandby,
  startEmbedding,
} from '../src/embedClient';
import { createEmbedWorkerApi, type EmbedWorkerDeps } from '../src/embedWorkerMain';
import { CLIP_B32_INT8, modelUrl } from '../src/models';
import { fakeRuntime, inputHashVector, MemoryCaches, shippedAssets } from './mlHelpers';

const BASE = '/models/';
const open: MessagePort[] = [];
const clients: EmbeddingClient[] = [];

afterEach(() => {
  clients.splice(0).forEach((c) => c.dispose());
  open.splice(0).forEach((p) => p.close());
});

function pixels(): RgbaPixels {
  return { data: new Uint8ClampedArray(4 * 16 * 12).fill(120), width: 16, height: 12 };
}

/** Exposes the worker API on one port and returns the other one as the "worker". */
function channel(deps: EmbedWorkerDeps): EmbedWorkerEndpoint & MessagePort {
  const { port1, port2 } = new MessageChannel();
  open.push(port1, port2);
  Comlink.expose(createEmbedWorkerApi(deps), port1 as unknown as Comlink.Endpoint);
  return Object.assign(port2, {
    terminate: () => port2.close(),
  }) as unknown as EmbedWorkerEndpoint & MessagePort;
}

/** Fake model bytes + matching assets; the runtime answers the self-check probes. */
async function workingDeps(
  options: { readonly failInference?: boolean } = {},
): Promise<{ deps: EmbedWorkerDeps; assets: MlAssetsInput; runs: () => number }> {
  const bytes = new TextEncoder().encode('fake model').buffer;
  const sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  const assets = structuredClone(shippedAssets());
  const self = assets.selfCheck as { visionSha256: string; probes: Record<string, number[]> };
  self.visionSha256 = sha;
  const refs = ['gradient', 'checker', 'stripes', 'dark', 'page'].map((n) =>
    Float32Array.from(self.probes[n] ?? []),
  );
  const caches = new MemoryCaches();
  let runs = 0;
  const deps: EmbedWorkerDeps = {
    spec: { ...CLIP_B32_INT8, sha256: sha, sizeBytes: bytes.byteLength, partBytes: null },
    createRuntime: () =>
      fakeRuntime((input, run) => {
        runs = run + 1;
        const ref = refs[run];
        if (ref) return ref; // the 5 self-check probes
        if (options.failInference === true)
          throw new Error('RuntimeError: memory access out of bounds');
        return inputHashVector(input, 512);
      }),
    loader: {
      caches,
      fetch: ((url: string) =>
        Promise.resolve(
          url === modelUrl(BASE, CLIP_B32_INT8.file)
            ? new Response(bytes.slice(0))
            : new Response(null, { status: 404 }),
        )) as typeof fetch,
    },
  };
  return { deps, assets, runs: () => runs };
}

/** Worker deps whose model file 404s. */
function missingModelDeps(): EmbedWorkerDeps {
  return {
    createRuntime: () => fakeRuntime(() => new Float32Array(512)),
    loader: {
      caches: null,
      fetch: () => Promise.resolve(new Response(null, { status: 404 })),
    },
  };
}

async function start(
  deps: EmbedWorkerDeps,
  assets: MlAssetsInput = shippedAssets(),
): Promise<EmbeddingClient> {
  const client = await startEmbedding({
    init: { baseUrl: BASE, assets },
    createWorker: () => channel(deps),
  });
  clients.push(client);
  return client;
}

describe('embeddingStandby', () => {
  it('hands off only idle workers, separates run ownership and terminates after 20 seconds', async () => {
    const { deps, assets } = await workingDeps();
    const endpoint = channel(deps);
    const terminate = vi.spyOn(endpoint, 'terminate');
    const createWorker = vi.fn(() => endpoint);
    const standby = embeddingStandby({ init: { baseUrl: BASE, assets }, createWorker }, () => true);
    const first = await standby.start();
    clients.push(first);
    const pending = first.analyze(pixels());
    expect(standby.retain(first)).toBe(false);
    const features = await pending;
    expect(features.embedding).not.toBeNull();
    expect(standby.retain(first)).toBe(true);
    const second = await standby.start();
    clients.push(second);
    await expect(first.analyze(pixels())).rejects.toMatchObject({ code: 'E_CANCELLED' });
    expect(await second.analyze(pixels())).toEqual(features);
    expect(createWorker).toHaveBeenCalledTimes(1);
    vi.useFakeTimers();
    try {
      expect(standby.retain(second)).toBe(true);
      vi.advanceTimersByTime(20000);
      expect(terminate).toHaveBeenCalledTimes(1);
    } finally {
      standby.clear();
      vi.useRealTimers();
    }
  });

  it('drops a parked session if it cannot stay in memory', async () => {
    const { deps, assets } = await workingDeps();
    let visible = true;
    const createWorker = vi.fn(() => channel(deps));
    const standby = embeddingStandby(
      { init: { baseUrl: BASE, assets }, createWorker },
      () => visible,
    );
    const first = await standby.start();
    clients.push(first);
    expect(standby.retain(first)).toBe(true);
    visible = false;
    const second = await standby.start();
    clients.push(second);
    expect(createWorker).toHaveBeenCalledTimes(2);
    expect(standby.retain(second)).toBe(false);
  });
});

describe('startEmbedding', () => {
  it('degrades to null features with an E_MODEL_LOAD_FAILED warning when the model file is missing', async () => {
    // prd 3.2.6, prd §4
    const client = await start(missingModelDeps());
    const features = await client.analyze(pixels());

    expect(client.status).toBe('degraded');
    expect(client.identity).toBeNull();
    expect(client.warning?.code).toBe('E_MODEL_LOAD_FAILED');
    expect(features).toEqual({
      embedding: null,
      zeroShot: null,
      subject: null,
      aesthetic: null,
      aestheticPrompt: null,
    });
  });

  it('degrades when the model file hash does not match the shipped spec', async () => {
    const { deps } = await workingDeps(); // serves bytes whose sha256 ≠ the shipped spec's
    const shippedUnsplit = { ...CLIP_B32_INT8, partBytes: null };

    const client = await start({ ...deps, spec: shippedUnsplit }, shippedAssets());

    expect(client.warning?.details?.reason).toBe('integrity');
  });

  it('degrades when the ONNX runtime cannot be constructed in the worker', async () => {
    const client = await start({
      createRuntime: () => {
        throw new Error('wasm missing');
      },
    });

    expect(client.status).toBe('degraded');
    expect(client.warning?.code).toBe('E_MODEL_LOAD_FAILED');
  });

  it('degrades when the worker cannot be started', async () => {
    const client = await startEmbedding({
      init: { baseUrl: BASE, assets: shippedAssets() },
      createWorker: () => {
        throw new Error('no Worker');
      },
    });

    expect(client.warning?.code).toBe('E_MODEL_LOAD_FAILED');
  });

  it('returns ML features through the worker when the model loads', async () => {
    const { deps, assets } = await workingDeps();
    const client = await start(deps, assets);

    const features = await client.analyze(pixels());

    expect(client.status).toBe('ready');
    expect(client.identity).toMatch(/^clip-b32-openai:quantized:wasm\|/);
    expect(features.embedding?.length).toBe(512);
    expect(features.zeroShot).not.toBeNull();
  });
});

describe('EmbeddingClient.analyze', () => {
  async function readyClient(
    options: { readonly failInference?: boolean } = {},
  ): Promise<{ client: EmbeddingClient; port: MessagePort; runs: () => number }> {
    const { deps, assets, runs } = await workingDeps(options);
    let port: (EmbedWorkerEndpoint & MessagePort) | null = null;
    const client = await startEmbedding({
      init: { baseUrl: BASE, assets },
      createWorker: () => (port = channel(deps)),
    });
    clients.push(client);
    return { client, port: port as unknown as MessagePort, runs };
  }

  it('rejects with E_CANCELLED when the signal is already aborted', async () => {
    const { client } = await readyClient();
    const controller = new AbortController();
    controller.abort();

    const error: unknown = await client
      .analyze(pixels(), controller.signal)
      .catch((e: unknown) => e);

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
  });

  it('rejects with E_CANCELLED after dispose', async () => {
    const { client } = await readyClient();
    client.dispose();

    const error: unknown = await client.analyze(pixels()).catch((e: unknown) => e);

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
  });

  it('rejects with E_CANCELLED when the signal aborts while the image is in the worker', async () => {
    const { client } = await readyClient();
    const controller = new AbortController();

    const pending = client.analyze(pixels(), controller.signal);
    controller.abort();
    const error: unknown = await pending.catch((e: unknown) => e);

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
  });

  it('rejects in-flight calls with E_CANCELLED when disposed', async () => {
    const { client } = await readyClient();

    const pending = client.analyze(pixels());
    client.dispose();
    const error: unknown = await pending.catch((e: unknown) => e);

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
  });

  it('rejects with E_CANCELLED after a degraded client is disposed', async () => {
    const client = await start(missingModelDeps());
    client.dispose();

    const error: unknown = await client.analyze(pixels()).catch((e: unknown) => e);

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
  });

  it('degrades to null features with a runtime warning when the worker crashes', async () => {
    // prd 3.2.6: a mid-run failure degrades, it never aborts the run
    const { client, port } = await readyClient();
    const warnings: string[] = [];
    client.onDegraded((w) => warnings.push(String(w.details?.reason)));
    const inFlight = client.analyze(pixels());

    port.dispatchEvent(new Event('error'));
    const features = [await inFlight, await client.analyze(pixels())];

    expect(features).toEqual([NO_ML_FEATURES, NO_ML_FEATURES]);
    expect(client.status).toBe('degraded');
    expect(client.warning?.code).toBe('E_MODEL_LOAD_FAILED');
    expect(warnings).toEqual(['runtime']);
  });

  it('degrades for the rest of the run when an inference fails in the worker', async () => {
    // prd 3.2.6
    const { client, runs } = await readyClient({ failInference: true });
    const warnings: string[] = [];
    client.onDegraded((w) => warnings.push(String(w.details?.reason)));

    const first = await client.analyze(pixels());
    const runsAfterFailure = runs();
    const second = await client.analyze(pixels());

    expect([first, second]).toEqual([NO_ML_FEATURES, NO_ML_FEATURES]);
    expect(client.status).toBe('degraded');
    expect(warnings).toEqual(['runtime']);
    expect(runs()).toBe(runsAfterFailure);
  });

  it('notifies a listener added after degrading at once', async () => {
    const client = await start(missingModelDeps());
    const warnings: string[] = [];

    client.onDegraded((w) => warnings.push(w.code));

    expect(warnings).toEqual(['E_MODEL_LOAD_FAILED']);
  });

  it('transfers pixels that are a view into a larger buffer', async () => {
    const { client } = await readyClient();
    const big = new Uint8ClampedArray(4 * 16 * 12 + 64).fill(120);
    const view = { data: big.subarray(32, 32 + 4 * 16 * 12), width: 16, height: 12 };

    const features = await client.analyze(view);

    expect(features.embedding?.length).toBe(512);
    expect(big.byteLength).toBe(4 * 16 * 12 + 64); // the caller's buffer is not detached
  });

  it('rejects with E_INTERNAL and stays ready when the input is larger than tier 1', async () => {
    // prd 3.2.1: tier-1 input ≤ 256 px long side; anything else is a caller bug
    const { client } = await readyClient();

    const error: unknown = await client
      .analyze({ data: new Uint8ClampedArray(257 * 200 * 4), width: 257, height: 200 })
      .catch((e: unknown) => e);

    expect(isAppError(error) && error.code).toBe('E_INTERNAL');
    expect(client.status).toBe('ready');
  });

  it('returns features for a long-screenshot tier-1 image (256×8)', async () => {
    const { client } = await readyClient();

    const features = await client.analyze({
      data: new Uint8ClampedArray(256 * 8 * 4).fill(200),
      width: 256,
      height: 8,
    });

    expect(features.embedding).not.toBeNull();
  });

  it('rejects with E_INTERNAL when the worker reports an analysis failure', async () => {
    const { client } = await readyClient();

    const error: unknown = await client
      .analyze({ data: new Uint8ClampedArray(0), width: 0, height: 0 })
      .catch((e: unknown) => e);

    expect(isAppError(error) && error.code).toBe('E_INTERNAL');
  });
});

describe('createEmbedWorkerApi', () => {
  it('returns null features with a runtime warning for this and every later call when inference fails', async () => {
    // prd 3.2.6
    const { deps, assets, runs } = await workingDeps({ failInference: true });
    const api = createEmbedWorkerApi(deps);
    await api.init({ baseUrl: BASE, assets });

    const first = await api.analyze(pixels());
    const runsAfterFailure = runs();
    const second = await api.analyze(pixels());

    for (const r of [first, second]) {
      expect(r.ok && r.features).toEqual(NO_ML_FEATURES);
      expect(r.ok && r.warning?.code).toBe('E_MODEL_LOAD_FAILED');
      expect(r.ok && r.warning?.details?.reason).toBe('runtime');
    }
    expect(runs()).toBe(runsAfterFailure);
  });

  it('returns E_INTERNAL without degrading when called before init', async () => {
    const { deps } = await workingDeps();

    const r = await createEmbedWorkerApi(deps).analyze(pixels());

    expect(r.ok ? null : r.error.code).toBe('E_INTERNAL');
  });
});
