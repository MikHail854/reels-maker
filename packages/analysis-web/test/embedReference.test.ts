/// <reference types="node" />
/**
 * Real-weights tests (task T13 "Done when"): the analysis-web embedding path vs the Python reference
 * (`tools/ml/reference_check.py --fixtures`, HF preprocessing + ORT CPU) on 5 synthetic fixtures.
 * Need the git-ignored weights (`tools/ml/install_app_models.py` or the T3 spike download); skipped
 * when absent. Runs ONNX Runtime Web's WASM backend in Node.
 */
import { SUBJECT_LABELS } from '@trip-pack/core';
import * as ort from 'onnxruntime-web';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { parseMlAssets } from '../src/embedding/assets';
import { Embedder, ortWasmRuntime } from '../src/embedding/embedder';
import { cosine } from '../src/embedding/scoring';
import { CLIP_B32_INT8, type EmbeddingModelSpec, loadEmbeddingModel } from '../src/models';
import {
  FIXTURE_NAMES,
  fileFetch,
  fixturePixels,
  fixtureReference,
  shippedAssets,
  weightsDir,
} from './mlHelpers';

const FP16: EmbeddingModelSpec = {
  ...CLIP_B32_INT8,
  variant: 'fp16',
  file: 'clip-b32-openai/vision.fp16.onnx',
  sha256: '35c4e0fb0aeee527dcde1693520b214a34424a786babd530f35366bad5844efd',
  sizeBytes: 176_080_659,
  partBytes: null, // offline reference only, never served
};

/**
 * fp16 graph: the same kernels in ORT Web WASM and ORT Python, so any drift is preprocessing →
 * the task target 1e-3. int8: dynamic-quantized kernels differ between ORT Web and ORT Python
 * (T3: browser 0.987–0.994), so the int8 bound is the T3 measurement, not 1e-3.
 */
const FP16_MAX_COS_DISTANCE = 1e-3;
const INT8_MIN_COS = 0.98;
const BASE = 'https://app.test/models/';

const runtime = ortWasmRuntime(ort, { crossOriginIsolated: true, hardwareConcurrency: 4 });
/** The int8 file as the app serves it: split into parts (T22) — look for the first part. */
const int8Dir = weightsDir(`${CLIP_B32_INT8.file}.part0`);
const fp16Dir = weightsDir(FP16.file);

function report(label: string, values: Readonly<Record<string, number>>): void {
  const text = Object.entries(values).map(([k, v]) => `${k}=${v.toPrecision(4)}`);
  console.info(`${label}: ${text.join(' ')}`);
}

describe.skipIf(int8Dir === null)('embedding model int8 vs Python reference', () => {
  let embedder: Embedder;
  const ref = fixtureReference('quantized');
  const cos: Record<string, number> = {};
  const emb: Record<string, Float32Array> = {};

  beforeAll(async () => {
    const state = await loadEmbeddingModel(runtime, {
      baseUrl: BASE,
      assets: shippedAssets(),
      fetch: fileFetch(BASE, int8Dir as URL),
      caches: null,
    });
    if (state.status !== 'ready') throw state.error;
    embedder = state.embedder;
    report('int8 self-check', {
      minProbeCosToPython: state.validity.minReferenceCos ?? NaN,
      probePairCosMedian: state.validity.pairCosMedian ?? NaN,
    });
    for (const name of FIXTURE_NAMES) emb[name] = await embedder.embed(fixturePixels(name));
  }, 120_000);

  afterAll(async () => {
    report('int8 cos to Python', cos);
    await embedder.release();
  });

  it('uses the same model file as the reference', () => {
    expect(ref.visionSha256).toBe(CLIP_B32_INT8.sha256);
  });

  it.each(FIXTURE_NAMES)(
    'matches the Python embedding of %s within the int8 kernel drift',
    (name) => {
      const expected = Float32Array.from(ref.images[name]?.embedding ?? []);

      cos[name] = cosine(emb[name] as Float32Array, expected);

      expect(cos[name]).toBeGreaterThanOrEqual(INT8_MIN_COS);
    },
  );

  it('returns L2-normalized embeddings of dimension 512 when analyzing a fixture', async () => {
    const f = await embedder.analyze(fixturePixels('landscape'));

    expect(f.embedding?.length).toBe(512);
    expect(cosine(f.embedding as Float32Array, f.embedding as Float32Array)).toBeCloseTo(1, 5);
  });

  it('scores the near-duplicate pair far above the dissimilar pair', () => {
    const similar = cosine(emb.landscape as Float32Array, emb.landscape_similar as Float32Array);
    const dissimilar = cosine(emb.landscape as Float32Array, emb.ui as Float32Array);
    report('int8 pair cos', { similar, dissimilar });

    expect(similar).toBeGreaterThanOrEqual(0.93); // prd 3.4 duplicate threshold
    expect(dissimilar).toBeLessThan(0.8);
  });

  it('classifies the phone-UI fixture as screenshot with all four labels in the softmax', () => {
    // prd 3.3
    const zs = embedder.features(emb.ui as Float32Array).zeroShot;

    expect(Object.keys(zs ?? {}).sort()).toEqual([
      'accidental',
      'document',
      'screenshot',
      'travel',
    ]);
    expect(zs?.screenshot).toBeGreaterThan(0.9);
    expect(Object.values(zs ?? {}).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
  });

  it('keeps the receipt fixture out of travel and close to the Python zero-shot', () => {
    // prd 3.3
    const zs = embedder.features(emb.document as Float32Array).zeroShot;
    const py = ref.images.document?.zeroShot ?? {};

    expect(zs?.travel).toBeLessThan(0.05);
    expect(Math.abs((zs?.document ?? 0) - (py.document ?? 0))).toBeLessThan(0.1);
  });

  it('gives the raw aesthetic head score like the Python reference', () => {
    // prd 3.5, prd 3.15.1: raw LAION score (0.05 of the old 0..1 mapping = 0.2 raw)
    const f = embedder.features(emb.landscape as Float32Array);
    const py = ref.images.landscape?.aestheticScore ?? NaN;

    expect(Math.abs((f.aesthetic ?? -100) - py)).toBeLessThan(0.2);
  });

  it('gives subject scores over all subject labels summing to 1', () => {
    // prd 3.15.1
    const s = embedder.features(emb.landscape as Float32Array).subject;

    expect(Object.keys(s ?? {})).toEqual([...SUBJECT_LABELS]);
    expect(Object.values(s ?? {}).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
  });
});

describe.skipIf(fp16Dir === null)(
  'embedding preprocessing vs Python reference (fp16 graph)',
  () => {
    let embedder: Embedder;
    const ref = fixtureReference('fp16');
    const dist: Record<string, number> = {};

    beforeAll(async () => {
      const { readFileSync } = await import('node:fs');
      const bytes = readFileSync(new URL(FP16.file, fp16Dir as URL));
      embedder = await Embedder.create(
        runtime,
        bytes,
        FP16,
        parseMlAssets(shippedAssets(), CLIP_B32_INT8),
      );
    }, 120_000);

    afterAll(async () => {
      report('fp16 1 - cos to Python', dist);
      await embedder.release();
    });

    it.each(FIXTURE_NAMES)(
      'matches the Python embedding of %s within 1e-3 cosine',
      async (name) => {
        const expected = Float32Array.from(ref.images[name]?.embedding ?? []);

        dist[name] = 1 - cosine(await embedder.embed(fixturePixels(name)), expected);

        expect(dist[name]).toBeLessThanOrEqual(FP16_MAX_COS_DISTANCE);
      },
    );
  },
);
