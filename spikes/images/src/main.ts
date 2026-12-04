/** T2 spike page: wiring of inputs, runs, rendering and results download. */
import { type Capabilities, detectCapabilities } from './capabilities';
import { benchDirectory, downloadBlob } from './exportIo';
import { isPhoto, isVideo, kindOf } from './kinds';
import { defaultWorkerCount } from './pool';
import { factText, toMarkdown, topErrors } from './report';
import { BENCHES, type BenchId, type RunOptions, type RunReport, runAll } from './runner';
import { makeSyntheticSet } from './syntheticSet';

function el<T extends HTMLElement>(id: string): T {
  const e = document.getElementById(id);
  if (!e) throw new Error(`#${id} missing`);
  return e as T;
}

const state: {
  files: File[];
  caps: Capabilities | null;
  report: RunReport | null;
  jpegs: Blob[];
  lastInputs: File[];
} = {
  files: [],
  caps: null,
  report: null,
  jpegs: [],
  lastInputs: [],
};

function log(msg: string): void {
  const box = el<HTMLDivElement>('log');
  box.textContent += `${new Date().toISOString().slice(11, 19)} ${msg}\n`;
  box.scrollTop = box.scrollHeight;
  console.info(`[spike] ${msg}`); // forwarded by run-headless.ts
}

function setStatus(s: string): void {
  el('status').textContent = s;
}

function cell(tag: 'td' | 'th', text: string, left = false): HTMLElement {
  const c = document.createElement(tag);
  c.textContent = text;
  if (left) c.className = 'l';
  return c;
}

function htmlTable(
  head: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
): HTMLTableElement {
  const t = document.createElement('table');
  const tr = t.insertRow();
  head.forEach((h) => tr.appendChild(cell('th', h)));
  for (const r of rows) {
    const row = t.insertRow();
    r.forEach((v, i) => row.appendChild(cell('td', v, i < 2 || i === r.length - 1)));
  }
  return t;
}

function renderCaps(caps: Capabilities): void {
  const box = el('caps');
  box.replaceChildren(
    htmlTable(
      ['capability', 'value'],
      Object.entries(caps).map(([k, v]) => [k, String(v)]),
    ),
  );
}

function renderReport(r: RunReport): void {
  const box = el('results');
  const rows = r.benches.map((b) => [
    b.bench,
    b.group,
    String(b.n),
    String(b.okPct),
    String(b.ms.p50),
    String(b.ms.p95),
    String(b.ms.max),
    (b.wallMs / 1000).toFixed(1),
    String(b.estFilesPerSec),
    String(b.benchFilesPerSec),
    String(b.benchMbPerSec),
    topErrors(b),
  ]);
  const facts = r.benches.flatMap((b) =>
    Object.entries(b.facts).map(([k, a]) => [b.bench, b.group, k, factText(a)]),
  );
  const md = document.createElement('pre');
  md.textContent = toMarkdown(r);
  md.style.whiteSpace = 'pre-wrap';
  box.replaceChildren(
    htmlTable(
      [
        'bench',
        'group',
        'n',
        'ok %',
        'p50 ms',
        'p95 ms',
        'max ms',
        'wall s',
        'est. group files/s',
        'bench files/s',
        'bench MB/s',
        'errors',
      ],
      rows,
    ),
    htmlTable(['bench', 'group', 'fact', 'value'], facts),
    md,
  );
  el<HTMLButtonElement>('dlJson').disabled = false;
  el<HTMLButtonElement>('dlMd').disabled = false;
}

function renderDataset(): void {
  const counts = new Map<string, number>();
  for (const f of state.files) counts.set(kindOf(f.name), (counts.get(kindOf(f.name)) ?? 0) + 1);
  const mb = state.files.reduce((s, f) => s + f.size, 0) / 1048576;
  el('dataset').textContent =
    `${state.files.length} files, ${mb.toFixed(0)} MB — ${[...counts].map(([k, n]) => `${k === 'system' ? 'ignored system files' : k}: ${n}`).join(', ')}`;
}

function renderBenchToggles(): void {
  const box = el('benches');
  for (const b of BENCHES) {
    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = true;
    cb.dataset.bench = b;
    label.append(cb, ` ${b}`);
    box.appendChild(label);
  }
}

function num(id: string, fallback: number): number {
  const v = Number(el<HTMLInputElement>(id).value);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

function options(mode: RunOptions['mode']): RunOptions {
  const benches = [...document.querySelectorAll<HTMLInputElement>('#benches input:checked')].map(
    (c) => c.dataset.bench as BenchId,
  );
  return {
    mode,
    workers: Math.max(1, num('workers', defaultWorkerCount())),
    sampleLimit: num('limit', 0),
    fullDecodeLimit: num('fullLimit', 30),
    benches,
  };
}

async function run(
  mode: RunOptions['mode'],
  files: File[],
  opts?: Partial<RunOptions>,
): Promise<RunReport> {
  const caps = state.caps ?? (await detectCapabilities());
  setStatus(`running ${mode}…`);
  const t0 = performance.now();
  const { report, jpegs } = await runAll(files, { ...options(mode), ...opts }, caps, log);
  state.report = report;
  state.jpegs = jpegs;
  state.lastInputs = files;
  renderReport(report);
  setStatus(`done in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  log('run finished');
  return report;
}

async function runSynthetic(opts?: Partial<RunOptions> & { count?: number }): Promise<RunReport> {
  const workers = opts?.workers ?? Math.max(1, num('workers', defaultWorkerCount()));
  const files = await makeSyntheticSet(opts?.count ?? num('synthCount', 100), workers, log);
  return run('synthetic', files, opts);
}

async function runDirectory(): Promise<void> {
  const originals = state.lastInputs
    .filter((f) => isPhoto(kindOf(f.name)) || isVideo(kindOf(f.name)))
    .slice(0, num('copyLimit', 50));
  if (!state.jpegs.length)
    log('no encoded JPEGs yet (run a benchmark with "encode" first) — only copying originals');
  setStatus('directory test…');
  const r = await benchDirectory(state.jpegs, originals);
  log(`directory: ${JSON.stringify(r)}`);
  if (state.report) {
    state.report.directory = r;
    renderReport(state.report);
  }
  setStatus('directory test done');
}

function guard(fn: () => Promise<unknown>): () => void {
  return () => {
    fn().catch((e: unknown) => {
      console.error(e);
      log(`ERROR: ${String(e)}`);
      setStatus('failed');
    });
  };
}

function onPick(input: HTMLInputElement): void {
  state.files = [...(input.files ?? [])].sort((a, b) =>
    (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name),
  );
  renderDataset();
}

function init(): void {
  el<HTMLInputElement>('workers').value = String(defaultWorkerCount());
  renderBenchToggles();
  el<HTMLInputElement>('folder').addEventListener('change', (e) =>
    onPick(e.target as HTMLInputElement),
  );
  el<HTMLInputElement>('files').addEventListener('change', (e) =>
    onPick(e.target as HTMLInputElement),
  );
  el('runReal').addEventListener(
    'click',
    guard(() =>
      state.files.length ? run('real', state.files) : Promise.reject(new Error('pick files first')),
    ),
  );
  el('runSynth').addEventListener(
    'click',
    guard(() => runSynthetic()),
  );
  el('runDir').addEventListener('click', guard(runDirectory));
  el('dlJson').addEventListener('click', () => {
    if (state.report)
      downloadBlob(
        new Blob([JSON.stringify(state.report, null, 2)], { type: 'application/json' }),
        `t2-${state.report.mode}-${state.report.date}.json`,
      );
  });
  el('dlMd').addEventListener('click', () => {
    if (state.report)
      downloadBlob(
        new Blob([toMarkdown(state.report)], { type: 'text/markdown' }),
        `t2-${state.report.mode}-${state.report.date}.md`,
      );
  });
  const ready = detectCapabilities().then((caps) => {
    state.caps = caps;
    renderCaps(caps);
    return caps;
  });
  // Hook for run-headless.ts (Playwright).
  (window as unknown as { __spike: unknown }).__spike = { ready, runSynthetic, toMarkdown };
}

init();
