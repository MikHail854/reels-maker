/** Tab 1: pick the trip folder, compute features + embeddings (cached), show the run summary. */
import { DEFAULT_SPIKE_ITEMS, MAX_FILES, poolSize } from './config';
import { cache } from './db';
import { asyncHandler, checked, h, inputValue, ms, setStatus, table } from './dom';
import { timingStats } from './imageMetrics';
import type { Ep } from './embed.worker';
import { rejectedModels } from './manifest';
import { analyzeFeatures, embedItems, filterPhotos, type PickedFile } from './pipeline';
import { revokeThumbs, state } from './state';
import type { Tier1Mode } from './types';
import {
  MAX_IDENTICAL_FRACTION,
  MAX_MEDIAN_PAIR_COS,
  MIN_COS_SPREAD,
  MIN_NEAR_COS,
  MIN_ZS_STD,
  type Quantiles,
} from './validity';

let picked: PickedFile[] = [];
const DEFAULT_MODEL = 'clip-b32-openai';
let controller: AbortController | null = null;

export function parseEps(v: string): Ep[] {
  if (v === 'wasm') return ['wasm'];
  if (v === 'webgpu') return ['webgpu'];
  return ['webgpu', 'wasm']; // prd 3.13: WebGPU EP, then WASM
}

function onPick(ev: Event): void {
  const input = ev.target;
  if (!(input instanceof HTMLInputElement) || !input.files) return;
  const limit = Math.min(MAX_FILES, Number(inputValue('limit')) || DEFAULT_SPIKE_ITEMS);
  picked = filterPhotos(input.files, limit);
  setStatus(
    `${String(picked.length)} photos selected (${String(state.skippedOther)} other files and ${String(state.skippedSystem)} ignored system files skipped, limit ${String(limit)}).`,
  );
}

function countBy<T>(xs: readonly T[], key: (x: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const x of xs) out[key(x)] = (out[key(x)] ?? 0) + 1;
  return out;
}

/**
 * Aggregates of the last Analyze run for headless runners (window.__SPIKE_ANALYZE__).
 * PRIVACY: counts and timings only — no names, paths, times or coordinates.
 */
export function analyzeAggregates(wall: { featuresSec: number; totalSec: number }): unknown {
  const it = state.items;
  const byExt = (f: (x: (typeof it)[number]) => number): Record<string, unknown> =>
    Object.fromEntries(
      [...new Set(it.map((x) => x.ext))].map((e) => [
        e,
        timingStats(it.filter((x) => x.ext === e).map(f)),
      ]),
    );
  return {
    picked: picked.length,
    skippedOther: state.skippedOther,
    skippedSystem: state.skippedSystem,
    analysed: it.length,
    analysedByExt: countBy(it, (x) => x.ext),
    errors: countBy(state.errors, (e) => `${e.code} .${e.ext}`),
    tier1Source: countBy(it, (x) => `${x.ext}:${x.tier1Source}`),
    decodePath: countBy(it, (x) => `${x.ext}:${x.decodePath}`),
    exifTime: countBy(it, (x) => `${x.ext}:${x.timeSource}`),
    gps: countBy(it, (x) => `${x.ext}:${String(x.hasGps)}`),
    make: countBy(it, (x) => `${x.ext}:${String(x.hasMake)}`),
    wall,
    metaMs: byExt((x) => x.timings.metaMs),
    tier2Ms: byExt((x) => x.timings.tier2Ms),
    tier1Ms: byExt((x) => x.timings.tier1Ms),
    facesMs: byExt((x) => x.timings.facesMs),
    embeddings: Object.fromEntries(
      [...state.embRuns.entries()].map(([k, r]) => [
        k,
        {
          ep: r.ep,
          requestedEps: r.requestedEps,
          blockedWebGpu: r.blockedWebGpu,
          loadMs: r.loadMs,
          cached: r.cached,
          preprocess: timingStats(r.preprocessMs),
          infer: timingStats(r.inferMs),
        },
      ]),
    ),
    validity: Object.fromEntries(state.validity),
    labels: labelMatch(),
    warnings: state.warnings.map((w) => w.slice(0, 200)),
  };
}

/** How many labelled ids match the analysed items (re-analysis must not orphan labels). Counts only. */
export function labelMatch(): Record<string, number> {
  const ids = new Set(state.items.map((x) => x.id));
  const count = (o: Record<string, unknown>): [number, number] => {
    const keys = Object.keys(o);
    return [keys.length, keys.filter((k) => ids.has(k)).length];
  };
  const [dup, dupMatched] = count(state.labels.reviewed);
  const [junk, junkMatched] = count(state.labels.junk);
  return { dupReviewed: dup, dupReviewedMatched: dupMatched, junk, junkMatched };
}

async function run(rerender: () => void): Promise<void> {
  if (picked.length === 0) {
    setStatus('Pick a folder first.');
    return;
  }
  controller = new AbortController();
  const signal = controller.signal;
  state.warnings = [];
  state.emb.clear();
  state.embRuns.clear();
  state.validity.clear();
  state.runId++;
  revokeThumbs();
  void cache.persist();
  const progress = (phase: string, done: number, total: number): void =>
    setStatus(`${phase}: ${String(done)} / ${String(total)}`);
  const t0 = performance.now();
  try {
    await analyzeFeatures(
      picked,
      { tier1Mode: inputValue('tier1') as Tier1Mode, faces: checked('faces') },
      signal,
      progress,
    );
    const tA = performance.now();
    for (const m of state.models) {
      for (const variant of Object.keys(m.vision)) {
        if (!checked(`use-${m.id}-${variant}`)) continue;
        const opts = {
          eps: parseEps(inputValue('ep')),
          threads: Number(inputValue('threads')) || poolSize(),
          batch: Number(inputValue('batch')) || 1,
          allowWebGpu: checked('allow-webgpu'),
        };
        await embedItems(m, variant, opts, signal, progress);
      }
    }
    const wall = { featuresSec: (tA - t0) / 1000, totalSec: (performance.now() - t0) / 1000 };
    (window as Window & { __SPIKE_ANALYZE__?: unknown }).__SPIKE_ANALYZE__ =
      analyzeAggregates(wall);
    setStatus(`Done: features ${ms(wall.featuresSec)} s, total ${ms(wall.totalSec)} s.`);
  } catch (e) {
    setStatus(
      e instanceof DOMException && e.name === 'AbortError' ? 'E_CANCELLED' : `Error: ${String(e)}`,
    );
  } finally {
    controller = null;
    rerender();
  }
}

const q = (x: Quantiles): string =>
  x.n === 0
    ? '—'
    : `${x.min.toFixed(3)} / ${x.median.toFixed(3)} / ${x.max.toFixed(3)} (n ${String(x.n)})`;

/** Embedding-validity self-check (validity.ts); degenerate models get a red banner. */
function validityView(): HTMLElement | null {
  if (state.validity.size === 0) return null;
  const rows = [...state.validity.entries()].map(([k, v]) => [
    k,
    q(v.pairCos),
    v.pairSpread.toFixed(3),
    q(v.nearIdentical),
    v.zsTopStd === null ? '—' : v.zsTopStd.toFixed(4),
    `${(v.identicalFraction * 100).toFixed(0)}%`,
    v.aestheticStd === null ? '—' : v.aestheticStd.toFixed(3),
    Object.entries(v.agreement ?? {})
      .map(([ref, a]) => `${ref}: ${a.median.toFixed(3)} (min ${a.min.toFixed(3)})`)
      .join(' · ') || '—',
    h('span', { class: v.degenerate ? 'bad' : 'ok' }, v.degenerate ? 'DEGENERATE' : 'ok'),
  ]);
  const bad = [...state.validity.entries()].filter(([, v]) => v.degenerate);
  return h(
    'div',
    {},
    bad.length
      ? h(
          'div',
          { class: 'banner-bad', role: 'alert' },
          `Degenerate embeddings — do NOT label or calibrate on: ${bad
            .map(([k, v]) => `${k} (${v.reasons.join('; ')})`)
            .join(' · ')}`,
        )
      : null,
    h('h3', {}, 'Embedding validity self-check'),
    table(
      [
        'model:variant',
        'pair cos min / median / max',
        'spread p95−p5',
        'near-identical frames cos (≤2 s, dHash ≤6)',
        'zero-shot top std',
        'identical vectors',
        'aesthetic std',
        'per-item cos vs WASM (median, min)',
        'verdict',
      ],
      rows,
    ),
    h(
      'p',
      { class: 'muted' },
      `Degenerate if: median pair cos > ${String(MAX_MEDIAN_PAIR_COS)}, spread < ${String(MIN_COS_SPREAD)}, near-identical median < ${String(MIN_NEAR_COS)}, zero-shot std < ${String(MIN_ZS_STD)}, or > ${String(MAX_IDENTICAL_FRACTION * 100)}% identical vectors.`,
    ),
  );
}

function summary(): HTMLElement {
  const it = state.items;
  if (it.length === 0) return h('p', { class: 'muted' }, 'No analysed items yet.');
  const avg = (f: (x: (typeof it)[number]) => number): string =>
    ms(it.reduce((s, x) => s + f(x), 0) / it.length);
  const thumbs = it.filter((x) => x.tier1Source === 'exif-thumb').length;
  const heifThumbs = it.filter((x) => x.tier1Source === 'heif-thumb').length;
  const libheif = it.filter((x) => x.decodePath === 'libheif').length;
  const exifTime = it.filter((x) => x.timeSource === 'exif').length;
  const runs = [...state.embRuns.entries()].map(([k, r]) => {
    const mean = r.inferMs.reduce((a, b) => a + b, 0) / Math.max(1, r.inferMs.length);
    const pre = r.preprocessMs.reduce((a, b) => a + b, 0) / Math.max(1, r.preprocessMs.length);
    return [
      k,
      `${r.ep}${r.blockedWebGpu ? ' (WebGPU blocked)' : ''}`,
      ms(r.loadMs),
      r.inferMs.length,
      ms(pre),
      ms(mean),
      r.cached,
    ];
  });
  return h(
    'div',
    {},
    h(
      'p',
      {},
      `Items: ${String(it.length)} · decode failures (E_DECODE_FAILED): ${String(state.errors.length)} · tier-1 from EXIF thumbnail: ${String(thumbs)} · from HEIF thumbnail item: ${String(heifThumbs)} · decoded via libheif: ${String(libheif)} · EXIF time: ${String(exifTime)}`,
    ),
    h(
      'p',
      {},
      `Mean ms/item (cached items included): meta ${avg((x) => x.timings.metaMs)} · decode+tier-2 ${avg((x) => x.timings.tier2Ms)} · faces ${avg((x) => x.timings.facesMs)} · tier-1 ${avg((x) => x.timings.tier1Ms)}`,
    ),
    table(
      [
        'model:variant',
        'EP',
        'load ms',
        'embedded now',
        'preprocess ms',
        'infer ms/img',
        'from cache',
      ],
      runs,
    ),
    validityView(),
    state.warnings.length ? h('pre', { class: 'bad' }, state.warnings.join('\n')) : null,
    state.errors.length
      ? h(
          'pre',
          { class: 'muted' },
          state.errors
            .slice(0, 10)
            .map((e) => `${e.code} .${e.ext}: ${e.detail}`)
            .join('\n'),
        )
      : null,
  );
}

export function renderAnalyze(root: HTMLElement, rerender: () => void): void {
  const env = `crossOriginIsolated=${String(self.crossOriginIsolated)} · WebGPU=${String('gpu' in navigator)} · hardwareConcurrency=${String(navigator.hardwareConcurrency)} · pool=${String(poolSize())}`;
  const modelRows = state.models.map((m) => [
    m.id,
    m.licenseSpdx,
    m.licenseVerdict,
    String(m.embeddingDim),
    h(
      'span',
      {},
      ...Object.entries(m.vision).map(([variant, f]) =>
        h(
          'label',
          {},
          h('input', {
            type: 'checkbox',
            id: `use-${m.id}-${variant}`,
            // Owner re-run default: OpenAI CLIP int8 + fp16 (docs/spikes/ml.md "Re-run").
            checked: m.id === DEFAULT_MODEL && m.available[variant] === true,
            disabled: !m.available[variant],
          }),
          ` ${variant} (${(f.sizeBytes / 1e6).toFixed(0)} MB${m.available[variant] ? '' : ', missing'})`,
        ),
      ),
    ),
    state.prompts.has(m.id) ? 'yes' : 'no',
    m.aestheticHead ?? '—',
  ]);
  root.replaceChildren(
    h('p', { class: 'muted' }, env),
    h(
      'fieldset',
      {},
      h('legend', {}, 'Embedding models (public/models via tools/ml/download_models.py)'),
      table(
        ['model', 'license', 'verdict', 'dim', 'vision variants', 'prompts', 'aesthetic head'],
        modelRows,
      ),
      h(
        'p',
        { class: 'muted' },
        `Rejected: ${rejectedModels()
          .map((r) => `${r.title} (${r.verdict})`)
          .join('; ')}`,
      ),
    ),
    h(
      'fieldset',
      {},
      h('legend', {}, 'Input — files stay on this device'),
      h(
        'label',
        {},
        'Folder ',
        h('input', { type: 'file', webkitdirectory: true, multiple: true, onchange: onPick }),
      ),
      h(
        'label',
        {},
        'or files ',
        h('input', { type: 'file', multiple: true, accept: 'image/*', onchange: onPick }),
      ),
      h(
        'label',
        {},
        'limit ',
        h('input', {
          id: 'limit',
          type: 'number',
          value: DEFAULT_SPIKE_ITEMS,
          min: 10,
          max: MAX_FILES,
          style: 'width:6em',
        }),
      ),
    ),
    h(
      'fieldset',
      {},
      h('legend', {}, 'Options'),
      h(
        'label',
        {},
        'tier-1 ',
        h(
          'select',
          { id: 'tier1' },
          h('option', { value: 'thumb-first' }, 'EXIF thumb if ≥160 px (prd)'),
          h('option', { value: 'decode' }, 'always decode (256 long side)'),
          h('option', { value: 'short224' }, 'experiment: short side 224'),
        ),
      ),
      h(
        'label',
        {},
        h('input', { type: 'checkbox', id: 'faces', checked: true }),
        ' FaceDetector (blurry-rule face guard)',
      ),
      h(
        'label',
        {},
        'EP ',
        h(
          'select',
          { id: 'ep' },
          h('option', { value: 'wasm', selected: true }, 'WASM (validated)'),
          h('option', { value: 'auto' }, 'WebGPU → WASM'),
          h('option', { value: 'webgpu' }, 'WebGPU'),
        ),
      ),
      h(
        'label',
        {
          title:
            'ORT Web WebGPU gives wrong embeddings (int8 degenerate, fp16 drift); without this box WebGPU falls back to WASM',
        },
        h('input', { type: 'checkbox', id: 'allow-webgpu' }),
        ' allow WebGPU EP (wrong numerics, test only)',
      ),
      h(
        'label',
        {},
        'WASM threads ',
        h('input', {
          id: 'threads',
          type: 'number',
          value: poolSize(),
          min: 1,
          max: 16,
          style: 'width:4em',
        }),
      ),
      h(
        'label',
        {},
        'batch ',
        h('input', { id: 'batch', type: 'number', value: 1, min: 1, max: 32, style: 'width:4em' }),
      ),
    ),
    h(
      'p',
      {},
      h('button', { onclick: asyncHandler(() => run(rerender)) }, 'Analyze'),
      ' ',
      h('button', { onclick: () => controller?.abort() }, 'Cancel'),
      ' ',
      h(
        'button',
        {
          onclick: asyncHandler(async () => {
            await cache.clear();
            setStatus('Cache cleared.');
          }),
        },
        'Clear IndexedDB cache (features + embeddings)',
      ),
      ' ',
      h(
        'button',
        {
          onclick: asyncHandler(async () => {
            await cache.clearEmb();
            setStatus('Embedding cache cleared (features and labels kept).');
          }),
        },
        'Clear embedding cache',
      ),
      h(
        'span',
        { class: 'muted' },
        ' Labels are stored separately (localStorage) and survive both buttons.',
      ),
    ),
    summary(),
  );
}
