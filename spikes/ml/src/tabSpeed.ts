/** Tab 2: embedding speed per model × EP × threads, faces speed, preprocessing check. */
import { benchEmbed, benchFaces, verifyPreprocessing } from './bench';
import { poolSize } from './config';
import { asyncHandler, checked, h, inputValue, ms, setStatus, table } from './dom';
import type { Ep } from './embed.worker';
import { state, type BenchRunParams } from './state';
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
  const p: BenchRunParams = {
    run: state.bench.runs.length,
    source: o.source,
    n: o.n,
    batch: o.batch,
  };
  state.bench.env = { ...(await benchEnv()), ...p };
  state.bench.runs.push(state.bench.env);
  const blobs = await inputs(o.source, o.n);
  for (const key of o.models) {
    const [id, variant] = key.split(':');
    const model = state.models.find((m) => m.id === id);
    if (!model || !variant) continue;
    for (const ep of o.eps) {
      for (const threads of ep === 'wasm' ? o.threads : [o.threads[0] ?? 1]) {
        setStatus(
          `замер ${key} ${ep} потоков=${String(threads)} на ${String(blobs.length)} изображениях…`,
        );
        state.bench.embed.push({
          ...(await benchEmbed(model, variant, ep, threads, blobs, o.batch)),
          ...p,
        });
      }
    }
  }
  if (o.faces) {
    setStatus('замер лиц (faces)…');
    const faceBlobs =
      o.source === 'synthetic' || state.files.size < 2
        ? blobs
        : [...state.files.values()].slice(0, o.n);
    // faces run on the picked originals unless the source is synthetic
    const faceSource = faceBlobs === blobs ? o.source : 'files';
    state.bench.faces.push(
      ...(await benchFaces(faceBlobs)).map((r) => ({ ...r, ...p, source: faceSource })),
    );
  }
  for (const variant of o.verify) {
    for (const m of state.models.filter((x) => x.available[variant])) {
      for (const ep of o.verifyEps) {
        setStatus(`проверка препроцессинга ${m.id}:${variant} на ${ep}…`);
        state.bench.verify.push(
          ...(await verifyPreprocessing(m, variant, o.threads[0] ?? poolSize(), ep)).map((r) => ({
            ...r,
            ...p,
          })),
        );
      }
    }
  }
  setStatus('Замер скорости завершён.');
}

export function speedTables(): HTMLElement {
  const b = state.bench;
  return h(
    'div',
    {},
    table(
      [
        'модель',
        'вариант',
        'EP',
        'потоки',
        'файл, МБ',
        'загрузка, мс',
        'сессия, мс',
        '1-й запуск, мс',
        'подготовка, ср.',
        'инференс, ср.',
        'инференс p50',
        'инференс p95',
        'фото/с',
        'ошибка',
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
      [
        'задача (faces)',
        'инициализация, мс',
        'мс/фото, ср.',
        'p50',
        'p95',
        'лиц найдено',
        'фото с лицами',
        'ошибка',
      ],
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
        'проверка: модель',
        'вариант',
        'EP',
        'изображение',
        'cos напрямую',
        'cos через tier-1 (256 по длинной)',
        'cos через short-224',
        'zero-shot в Python',
        'zero-shot в браузере',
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
      h('legend', {}, 'Замер скорости эмбеддингов (для разработчика)'),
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
        'потоки ',
        h('input', { id: 'b-threads', value: `1,${String(poolSize())}`, style: 'width:6em' }),
      ),
      h(
        'label',
        {},
        'изображений ',
        h('input', { id: 'b-n', type: 'number', value: 50, style: 'width:5em' }),
      ),
      h(
        'label',
        {},
        'пакет (batch) ',
        h('input', { id: 'b-batch', type: 'number', value: 1, style: 'width:4em' }),
      ),
      h(
        'label',
        {},
        'источник ',
        h(
          'select',
          { id: 'b-src' },
          h('option', { value: 'synthetic' }, 'синтетические'),
          h('option', { value: 'items' }, 'проанализированные tier-1'),
          h('option', { value: 'files' }, 'выбранные оригиналы'),
        ),
      ),
      h(
        'label',
        {},
        h('input', { type: 'checkbox', id: 'b-faces', checked: true }),
        ' лица (faces)',
      ),
      h(
        'label',
        {},
        h('input', { type: 'checkbox', id: 'b-verify', checked: true }),
        ' проверить препроцессинг',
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
        'Запустить',
      ),
    ),
    h(
      'p',
      { class: 'muted' },
      'На синтетических изображениях лиц нет, поэтому цифры landmarker — нижняя граница (mesh/blendshapes считаются только для найденных лиц). Для реальных цифр выберите источник «выбранные оригиналы» на фото поездки.',
    ),
    speedTables(),
  );
}
