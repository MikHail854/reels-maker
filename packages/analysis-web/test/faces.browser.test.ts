/**
 * Real-model face tests (task T14 "Done when"): MediaPipe Face Detector (full-range) + Face
 * Landmarker in the real `faces.worker.ts` (Comlink, module worker) on licensed 512 px fixtures
 * (`test/fixtures/faces/README.md`). Need the git-ignored face models
 * (`tools/ml/install_app_models.py`); skipped when absent.
 */
import { type Faces, type Rect, rectSchema } from '@trip-pack/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { faceCrop } from '../src/faces/geometry';
import { createMediaPipeFaceRuntime } from '../src/faces/mediapipe';
import { type FacesClient, startFaces } from '../src/facesClient';
import {
  FACE_DETECTOR_FULL_RANGE,
  FACE_LANDMARKER_V1,
  type FaceModelSpec,
  loadModelAsset,
  modelUrl,
} from '../src/models';

declare const __FACES_WASM_BASE__: string;
declare const __FACES_MODEL_BASE__: string | null;

const MODEL_BASE = __FACES_MODEL_BASE__;
const INIT = { baseUrl: MODEL_BASE ?? '/missing/', wasmBaseUrl: __FACES_WASM_BASE__ };

/** Hand-labelled face centers (normalized) of the fixtures, from the source images. */
const FACE_CENTERS: Readonly<Record<string, ReadonlyArray<readonly [number, number]>>> = {
  'one_open.jpg': [[0.5, 0.45]],
  'one_smile_closed.jpg': [[0.432, 0.516]],
  'statue_closed.jpg': [[0.542, 0.203]],
  'group6.jpg': [
    [0.196, 0.273],
    [0.336, 0.371],
    [0.435, 0.297],
    [0.625, 0.266],
    [0.707, 0.332],
    [0.82, 0.222],
  ],
  'group6_heads.jpg': [
    [0.149, 0.343],
    [0.305, 0.578],
    [0.416, 0.4],
    [0.627, 0.328],
    [0.719, 0.484],
    [0.845, 0.218],
  ],
};

async function bitmap(name: string): Promise<ImageBitmap> {
  const url = name.endsWith('.png')
    ? new URL(`./fixtures/ml/${name}`, import.meta.url)
    : new URL(`./fixtures/faces/${name}`, import.meta.url);
  return createImageBitmap(await (await fetch(url)).blob());
}

function contains(r: Rect, [x, y]: readonly [number, number]): boolean {
  return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
}

/** Every labelled center lies in exactly one box and every box holds exactly one center. */
function expectBoxesMatch(faces: Faces, centers: ReadonlyArray<readonly [number, number]>): void {
  expect(faces.count).toBe(centers.length);
  for (const c of centers) expect(faces.boxes.filter((b) => contains(b, c))).toHaveLength(1);
  for (const b of faces.boxes) expect(centers.filter((c) => contains(b, c))).toHaveLength(1);
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
}

describe.skipIf(MODEL_BASE === null)('faces with the real MediaPipe models', () => {
  let client: FacesClient;

  async function analyze(name: string): Promise<Faces> {
    const faces = await client.analyze(await bitmap(name));
    if (faces === null) throw new Error('faces = null with ready models');
    // Storable as ItemFeatures.faces (prd 2.2): valid rects, count = boxes.length.
    expect(faces.boxes).toHaveLength(faces.count);
    for (const b of faces.boxes) expect(rectSchema.safeParse(b).success).toBe(true);
    return faces;
  }

  beforeAll(async () => {
    client = await startFaces({ init: INIT, size: 1 });
  }, 60_000);

  afterAll(() => client.dispose());

  it('loads the models in the worker', () => {
    expect(client.status).toBe('ready');
    expect(client.warning).toBeNull();
  });

  it('returns null for RGBA pixels of the wrong length and stays ready', async () => {
    const bad = { data: new Uint8ClampedArray(10), width: 4, height: 4 };

    const faces = await client.analyze(bad);

    expect(faces).toBeNull();
    expect(client.status).toBe('ready');
  });

  it('analyzes RGBA pixels like a bitmap', async () => {
    const img = await bitmap('one_open.jpg');
    const ctx = new OffscreenCanvas(img.width, img.height).getContext('2d');
    if (!ctx) throw new Error('2d context unavailable');
    ctx.drawImage(img, 0, 0);
    img.close();
    const { data, width, height } = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);

    const faces = await client.analyze({ data, width, height });

    expect(faces?.count).toBe(1);
  });

  it.each(['landscape.png', 'dark.png', 'document.png', 'ui.png'])(
    'finds no face when the image %s has none',
    async (name) => {
      const faces = await analyze(name);

      expect(faces).toEqual({ count: 0, boxes: [], smile: 0, eyesOpen: 0 });
    },
  );

  it('finds one large face with open eyes in a close-up portrait', async () => {
    const faces = await analyze('one_open.jpg');

    expectBoxesMatch(faces, FACE_CENTERS['one_open.jpg'] ?? []);
    // prd 3.3.5: a face ≥ 5% of the frame exempts the photo from `blurry`
    const box = faces.boxes[0];
    expect(box && box.w * box.h).toBeGreaterThan(0.05);
    expect(faces.eyesOpen).toBeGreaterThan(0.8);
  });

  it('reports a high smile and low eyesOpen when a person smiles with closed eyes', async () => {
    // prd 3.15.5 faceTerm = 0.6 + 0.4·(0.5·smile + 0.5·eyesOpen)
    const faces = await analyze('one_smile_closed.jpg');

    expectBoxesMatch(faces, FACE_CENTERS['one_smile_closed.jpg'] ?? []);
    expect(faces.smile).toBeGreaterThan(0.6);
    expect(faces.eyesOpen).toBeLessThan(0.5);
  });

  it('reports closed eyes and no smile on a sculpted face with closed eyes', async () => {
    const faces = await analyze('statue_closed.jpg');

    expectBoxesMatch(faces, FACE_CENTERS['statue_closed.jpg'] ?? []);
    expect(faces.smile).toBeLessThan(0.2);
    expect(faces.eyesOpen).toBeLessThan(0.5);
  });

  it.each(['group6.jpg', 'group6_heads.jpg'])(
    'finds all six small faces, mostly smiling with open eyes, in the group shot %s',
    async (name) => {
      const faces = await analyze(name);

      expectBoxesMatch(faces, FACE_CENTERS[name] ?? []);
      // 4 of 6 smile (3 broadly), 2 neutral; measured 0.46 / 0.81–0.84 on 2026-12-06
      expect(faces.smile).toBeGreaterThan(0.35);
      expect(faces.eyesOpen).toBeGreaterThan(0.7);
    },
  );
});

describe.skipIf(MODEL_BASE === null)('faces when the models are unavailable', () => {
  it('degrades to faces = null with E_MODEL_LOAD_FAILED in the real worker', async () => {
    // prd 3.2.6
    const client = await startFaces({ init: { ...INIT, baseUrl: '/no-models/' }, size: 1 });
    const input = await bitmap('one_open.jpg');

    const faces = await client.analyze(input);
    client.dispose();

    expect(client.status).toBe('degraded');
    expect(client.warning?.code).toBe('E_MODEL_LOAD_FAILED');
    expect(faces).toBeNull();
    expect(input.width).toBe(0); // closed
  });
});

describe.skipIf(MODEL_BASE === null)('face model cost', () => {
  it('measures the detector per image and the landmarker per face', async () => {
    const load = async (s: FaceModelSpec): Promise<Uint8Array> =>
      new Uint8Array(
        await loadModelAsset(
          { id: s.id, url: modelUrl(INIT.baseUrl, s.file), sha256: s.sha256 },
          { caches: null },
        ),
      );
    const runtime = await createMediaPipeFaceRuntime(
      { wasmBaseUrl: INIT.wasmBaseUrl, moduleLoader: false }, // window: classic loader
      {
        detector: await load(FACE_DETECTOR_FULL_RANGE),
        landmarker: await load(FACE_LANDMARKER_V1),
      },
    );
    const img = await bitmap('group6.jpg');
    const faces = runtime.detect(img);
    const detectMs: number[] = [];
    const landmarkMs: number[] = [];

    for (let i = 0; i < 20; i++) {
      let t = performance.now();
      runtime.detect(img);
      detectMs.push(performance.now() - t);
      for (const f of faces) {
        t = performance.now();
        runtime.blendshapes(img, faceCrop(f.box, img.width, img.height));
        landmarkMs.push(performance.now() - t);
      }
    }
    img.close();
    runtime.close();

    console.info(
      `face cost (main thread, CPU delegate): detector ${median(detectMs).toFixed(1)} ms/img, ` +
        `landmarker ${median(landmarkMs).toFixed(1)} ms/face (median of ${String(landmarkMs.length)})`,
    );
    expect(faces).toHaveLength(6);
    expect(median(landmarkMs)).toBeGreaterThan(0);
  }, 60_000);
});
