/// <reference types="node" />
/**
 * Test helpers of the embedding step (T13): committed ML assets, the Python reference fixtures,
 * the locally downloaded model weights (git-ignored), a minimal PNG decoder and fakes for
 * fetch / Cache Storage / the ONNX runtime.
 */
import { existsSync, readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

import type { MlAssetsInput } from '../src/embedding/assets';
import type { OrtRuntime, OrtSessionLike, OrtTensorLike } from '../src/embedding/embedder';
import type { RgbaPixels } from '../src/embedding/preprocess';
import type { CacheLike, CacheStorageLike } from '../src/models';

const REPO = new URL('../../../', import.meta.url);
const ASSETS_ML = new URL('packages/assets/ml/', REPO);
const FIXTURES = new URL('test/fixtures/ml/', new URL('../', import.meta.url));

function readJson(url: URL): unknown {
  return JSON.parse(readFileSync(url, 'utf8')) as unknown;
}

/** The committed `@trip-pack/assets/ml` JSON files, as the app would inject them. */
export function shippedAssets(): MlAssetsInput {
  return {
    prompts: readJson(new URL('prompts.json', ASSETS_ML)),
    aestheticHead: readJson(new URL('aesthetic-head.json', ASSETS_ML)),
    selfCheck: readJson(new URL('selfcheck.json', ASSETS_ML)),
  };
}

/** Python reference of one fixture (tools/ml/reference_check.py --fixtures). */
export type FixtureReference = {
  readonly size: readonly [number, number];
  readonly embedding: readonly number[];
  readonly zeroShot: Readonly<Record<string, number>>;
  readonly aestheticScore: number;
};

/** Fixture names (synthetic, own work). */
export const FIXTURE_NAMES = ['dark', 'ui', 'document', 'landscape', 'landscape_similar'] as const;

/** `reference.json`: variant → { visionSha256, images }. */
export function fixtureReference(variant: 'quantized' | 'fp16'): {
  readonly visionSha256: string;
  readonly images: Readonly<Record<string, FixtureReference>>;
} {
  const ref = readJson(new URL('reference.json', FIXTURES)) as {
    variants: Record<string, { visionSha256: string; images: Record<string, FixtureReference> }>;
  };
  const v = ref.variants[variant];
  if (!v) throw new Error(`no reference for ${variant}`);
  return v;
}

/** Decodes a fixture PNG to RGBA. */
export function fixturePixels(name: string): RgbaPixels {
  return decodePng(readFileSync(new URL(`${name}.png`, FIXTURES)));
}

/** Directories that may hold the downloaded weights (both git-ignored). */
const WEIGHT_DIRS = [
  new URL('apps/web/public/models/', REPO),
  new URL('spikes/ml/public/models/', REPO),
];

/** Directory with `<file>` of the model, or null when the weights were not downloaded. */
export function weightsDir(file: string): URL | null {
  return WEIGHT_DIRS.find((dir) => existsSync(new URL(file, dir))) ?? null;
}

/** `fetch` that serves files below `dir` for URLs below `base`; 404 otherwise. Counts calls. */
export function fileFetch(base: string, dir: URL): typeof fetch & { calls: string[] } {
  const calls: string[] = [];
  const fn = (input: RequestInfo | URL): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    const path = url.startsWith(base) ? new URL(url.slice(base.length), dir) : null;
    if (path === null || !existsSync(path))
      return Promise.resolve(new Response(null, { status: 404 }));
    return Promise.resolve(new Response(readFileSync(path)));
  };
  return Object.assign(fn, { calls });
}

/** In-memory Cache Storage. */
export class MemoryCaches implements CacheStorageLike {
  readonly entries = new Map<string, ArrayBuffer>();
  puts = 0;
  failPut = false;

  open(): Promise<CacheLike> {
    return Promise.resolve({
      match: (url: string) => {
        const bytes = this.entries.get(url);
        return Promise.resolve(bytes === undefined ? undefined : new Response(bytes.slice(0)));
      },
      put: async (url: string, response: Response) => {
        if (this.failPut) throw new DOMException('quota', 'QuotaExceededError');
        this.puts++;
        this.entries.set(url, await response.arrayBuffer());
      },
      delete: (url: string) => Promise.resolve(this.entries.delete(url)),
    });
  }
}

/** Fake ONNX runtime: `embed(input)` decides the output vector of every run. */
export function fakeRuntime(
  embed: (input: Float32Array, run: number) => Float32Array,
  names: { readonly input?: string; readonly output?: string } = {},
): OrtRuntime & { released: number; runs: number } {
  const state = { released: 0, runs: 0 };
  const session: OrtSessionLike = {
    inputNames: [names.input ?? 'pixel_values'],
    outputNames: [names.output ?? 'image_embeds'],
    run(feeds) {
      const t = Object.values(feeds)[0] as OrtTensorLike;
      const data = embed(t.data as Float32Array, state.runs++);
      return Promise.resolve({
        [names.output ?? 'image_embeds']: { type: 'float32', data, dims: [1, data.length] },
      });
    },
    release() {
      state.released++;
      return Promise.resolve();
    },
  };
  return Object.assign(state, {
    executionProvider: 'wasm' as const,
    threads: 1,
    createSession: () => Promise.resolve(session),
    createTensor: (data: Float32Array, dims: ReadonlyArray<number>) => ({
      type: 'float32',
      data,
      dims,
    }),
  });
}

/** Deterministic pseudo-random unit vector derived from the input pixels (diverse per image). */
export function inputHashVector(input: Float32Array, dim: number): Float32Array {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 97)
    h = Math.imul(h ^ Math.round((input[i] ?? 0) * 1000), 16777619);
  const v = new Float32Array(dim);
  for (let i = 0; i < dim; i++) {
    h = Math.imul(h ^ i, 16777619) >>> 0;
    v[i] = (h / 2 ** 32) * 2 - 1;
  }
  return v;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Minimal PNG decoder: 8-bit RGB / RGBA, non-interlaced (what Pillow writes for the fixtures). */
export function decodePng(png: Buffer): RgbaPixels {
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat: Buffer[] = [];
  while (pos < png.length) {
    const len = png.readUInt32BE(pos);
    const type = png.toString('latin1', pos + 4, pos + 8);
    const body = png.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      colorType = body[9] ?? 0;
      if (body[8] !== 8 || body[12] !== 0 || (colorType !== 2 && colorType !== 6)) {
        throw new Error('unsupported PNG');
      }
    } else if (type === 'IDAT') idat.push(body);
    pos += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const rows = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] ?? 0;
    for (let x = 0; x < stride; x++) {
      const cur = raw[y * (stride + 1) + 1 + x] ?? 0;
      const a = x >= bpp ? (rows[y * stride + x - bpp] ?? 0) : 0;
      const b = y > 0 ? (rows[(y - 1) * stride + x] ?? 0) : 0;
      const c = x >= bpp && y > 0 ? (rows[(y - 1) * stride + x - bpp] ?? 0) : 0;
      const pred = [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter] ?? 0;
      rows[y * stride + x] = (cur + pred) & 0xff;
    }
  }
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    for (let ch = 0; ch < 3; ch++) data[i * 4 + ch] = rows[i * bpp + ch] ?? 0;
    data[i * 4 + 3] = bpp === 4 ? (rows[i * bpp + 3] ?? 255) : 255;
  }
  return { data, width, height };
}
