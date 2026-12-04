/** Tab 2: embedding speed per model × EP × threads, faces speed, preprocessing check. */
import { benchEmbed, benchFaces, verifyPreprocessing } from './bench';
import { poolSize } from './config';
import { asyncHandler, checked, h, inputValue, ms, setStatus, table } from './dom';
import type { Ep } from './embed.worker';
import { state } from './state';
import { syntheticJpegs } from './synthetic';

export type SpeedOptions = {
  n: number;
  source: 'synthetic' | 'items' | 'files';
  models: readonly string[]; // `${id}:${variant}`
  eps: readonly Ep[];
  threads: readonly number[];
  batch: number;
  faces: boolean;
  /** vision variants to verify against the Python reference; [] = skip */
  verify: readonly string[];
  /** EPs for the reference check (WASM = the validated baseline; WebGPU exposes EP numerics). */
  verifyEps: readonly Ep[];
};

async function inputs(source: SpeedOptions['source'], n: number): Promise<Blob[]> {
  if (source === 'items' && state.items.length > 1)
    return state.items.slice(0, n).map((i) => i.tier1);
  if (source === 'files' && state.files.size > 1) return [...state.files.values()].slice(0, n);
  return syntheticJpegs(n);
}

type GpuLike = { requestAdapter(): Promise<{ info?: Record<string, unknown> } | null> };

/** WebGPU adapter vendor/architecture/description (which GPU, or a software adapter). */
async function gpuAdapterInfo(): Promise<Record<string, unknown> | null> {
  const gpu = (navigator as Navigator & { gpu?: GpuLike }).gpu;
  if (!gpu) return null;
  try {
    const info = (await gpu.requestAdapter())?.info;
    if (!info) return null;
    const pick = ['vendor', 'architecture', 'device', 'description', 'isFallbackAdapter'] as const;
    return Object.fromEntries(pick.map((k) => [k, info[k] ?? null]));
  } catch (e) {
    return { error: String(e) };
  }
}

export async function benchEnv(): Promise<Record<string, unknown>> {
  return {
    webgpuAdapter: await gpuAdapterInfo(),
    userAgent: navigator.userAgent,
    hardwareConcurrency: navigator.hardwareConcurrency,
    crossOriginIsolated: self.crossOriginIsolated,
    webgpu: 'gpu' in navigator,
    deviceMemoryGb: (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? null,
    date: new Date().toISOString(),
  };
}

export async function runSpeed(o: SpeedOptions): Promise<void> {
  state.bench.env = { ...(await benchEnv()), source: o.source, n: o.n, batch: o.batch };
  const blobs = await inputs(o.source, o.n);
  for (const key of o.models) {
    const [id, variant] = key.split(':');
    const model = state.models.find((m) => m.id === id);
    if (!model || !variant) continue;
    for (const ep of o.eps) {
      for (const threads of ep === 'wasm' ? o.threads : [o.threads[0] ?? 1]) {
        setStatus(
          `bench ${key} ${ep} threads=${String(threads)} on ${String(blobs.length)} images…`,
        );
        state.bench.embed.push(await benchEmbed(model, variant, ep, threads, blobs, o.batch));
      }
    }
  }
  if (o.faces) {
    setStatus('bench faces…');
    const faceBlobs =
      o.source === 'synthetic' || state.files.size < 2
        ? blobs
        : [...state.files.values()].slice(0, o.n);
    state.bench.faces.push(...(await benchFaces(faceBlobs)));
  }
  for (const variant of o.verify) {
    for (const m of state.models.filter((x) => x.available[variant])) {
      for (const ep of o.verifyEps) {
        setStatus(`verify preprocessing ${m.id}:${variant} on ${ep}…`);
        state.bench.verify.push(
          ...(await verifyPreprocessing(m, variant, o.threads[0] ?? poolSize(), ep)),
        );
      }
    }
  }
  setStatus('Benchmark done.');
}

export function speedTables(): HTMLElement {
  const b = state.bench;
  return h(
    'div',
    {},
    table(
      [
        'model',
        'variant',
        'EP',
        'threads',
        'file MB',
        'fetch ms',
        'session ms',
        '1st run ms',
        'prep mean',
        'infer mean',
        'infer p50',
        'infer p95',
        'img/s',
        'error',
      ],
      b.embed.map((r) => [
        r.model,
        r.variant,
        r.ep,
        r.threads,
        r.fileMb.toFixed(0),
        ms(r.fetchMs),
        ms(r.sessionMs),
        ms(r.firstRunMs),
        ms(r.preprocess.meanMs),
        ms(r.infer.meanMs),
        ms(r.infer.medianMs),
        ms(r.infer.p95Ms),
        r.imagesPerSec.toFixed(1),
        r.error ?? '',
      ]),
    ),
    table(
      ['faces task', 'init ms', 'ms/img mean', 'p50', 'p95', 'faces', 'imgs with faces', 'error'],
      b.faces.map((r) => [
        r.task,
        ms(r.initMs),
        ms(r.perImage.meanMs),
        ms(r.perImage.medianMs),
        ms(r.perImage.p95Ms),
        r.facesFound,
        r.imagesWithFaces,
        r.error ?? '',
      ]),
    ),
    table(
      [
        'verify model',
        'variant',
        'EP',
        'image',
        'cos direct',
        'cos via tier-1 (256 long)',
        'cos via short-224',
        'python zero-shot',
        'browser zero-shot',
      ],
      b.verify.map((r) => [
        r.model,
        r.variant,
        r.ep,
        r.image,
        r.direct.toFixed(4),
        r.viaTier1.toFixed(4),
        r.viaShort224.toFixed(4),
        r.pythonZs,
        r.oursZs,
      ]),
    ),
    h('pre', { id: 'bench-json' }, JSON.stringify(b, null, 1)),
  );
}

export function renderSpeed(root: HTMLElement, rerender: () => void): void {
  const keys = state.models.flatMap((m) =>
    Object.keys(m.vision)
      .filter((v) => m.available[v])
      .map((v) => `${m.id}:${v}`),
  );
  root.replaceChildren(
    h(
      'fieldset',
      {},
      h('legend', {}, 'Embedding benchmark'),
      h(
        'p',
        {},
        ...keys.map((k) =>
          h(
            'label',
            {},
            h('input', { type: 'checkbox', id: `b-${k}`, checked: k.endsWith(':quantized') }),
            ` ${k}`,
          ),
        ),
      ),
      h('label', {}, h('input', { type: 'checkbox', id: 'b-wasm', checked: true }), ' WASM'),
      h(
        'label',
        {},
        h('input', { type: 'checkbox', id: 'b-webgpu', checked: 'gpu' in navigator }),
        ' WebGPU',
      ),
      h(
        'label',
        {},
        'threads ',
        h('input', { id: 'b-threads', value: `1,${String(poolSize())}`, style: 'width:6em' }),
      ),
      h(
        'label',
        {},
        'images ',
        h('input', { id: 'b-n', type: 'number', value: 50, style: 'width:5em' }),
      ),
      h(
        'label',
        {},
        'batch ',
        h('input', { id: 'b-batch', type: 'number', value: 1, style: 'width:4em' }),
      ),
      h(
        'label',
        {},
        'source ',
        h(
          'select',
          { id: 'b-src' },
          h('option', { value: 'synthetic' }, 'synthetic'),
          h('option', { value: 'items' }, 'analysed tier-1 images'),
          h('option', { value: 'files' }, 'picked originals'),
        ),
      ),
      h('label', {}, h('input', { type: 'checkbox', id: 'b-faces', checked: true }), ' faces'),
      h(
        'label',
        {},
        h('input', { type: 'checkbox', id: 'b-verify', checked: true }),
        ' verify preprocessing',
      ),
      h(
        'button',
        {
          onclick: asyncHandler(async () => {
            await runSpeed({
              n: Number(inputValue('b-n')) || 50,
              source: inputValue('b-src') as SpeedOptions['source'],
              models: keys.filter((k) => checked(`b-${k}`)),
              eps: (['wasm', 'webgpu'] as const).filter((e) => checked(`b-${e}`)),
              threads: inputValue('b-threads')
                .split(',')
                .map(Number)
                .filter((x) => x > 0),
              batch: Number(inputValue('b-batch')) || 1,
              faces: checked('b-faces'),
              verify: checked('b-verify') ? ['quantized', 'fp16'] : [],
              verifyEps: (['wasm', 'webgpu'] as const).filter((e) => checked(`b-${e}`)),
            });
            rerender();
          }),
        },
        'Run',
      ),
    ),
    h(
      'p',
      { class: 'muted' },
      'Faces on synthetic images find no faces: landmarker numbers are then a lower bound (mesh/blendshapes run only per detected face). Use "picked originals" on the trip set.',
    ),
    speedTables(),
  );
}
