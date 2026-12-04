/** Orchestrates one benchmark run over a file list (real or synthetic). Main thread. */
import type { Remote } from 'comlink';
import type { BenchApi } from './bench.worker';
import type { Capabilities } from './capabilities';
import { benchZip } from './exportIo';
import { type FileKind, isPhoto, isVideo, kindOf } from './kinds';
import { MemoryMonitor } from './memory';
import type { HeicPath } from './pipeline';
import { WorkerPool } from './pool';
import { dist, round, summarize } from './stats';
import type { BenchSummary, Extra, FileResult, MemorySample, PhaseTiming } from './types';

export const BENCHES = [
  'hash',
  'exif',
  'thumb',
  'decode256',
  'decode256low',
  'decode512',
  'decodeFull',
  'libheif',
  'heicWebCodecs',
  'video',
  'pipeline',
  'encode',
  'zip',
] as const;
export type BenchId = (typeof BENCHES)[number];

/** prd 5 export target: 10 carousels × 10 slides. */
export const EXPORT_SLIDES = 100;

export type RunOptions = {
  mode: 'real' | 'synthetic';
  workers: number;
  sampleLimit: number;
  fullDecodeLimit: number;
  benches: ReadonlyArray<BenchId>;
};

export type DatasetStats = Record<
  string,
  { count: number; totalMB: number; p50MB: number; p95MB: number }
>;

export type RunReport = {
  spike: 'T2-images';
  reportVersion: 1;
  mode: 'real' | 'synthetic';
  date: string;
  settings: Omit<RunOptions, 'mode'>;
  capabilities: Capabilities;
  heic: Extra;
  dataset: DatasetStats;
  /** Files not analysed: OS sidecars (`system`) and unsupported extensions (`other`). Counts only. */
  ignored: { system: number; other: number };
  phases: PhaseTiming[];
  memory: MemorySample[];
  memoryPeak: { mainHeap: number | null; ua: number | null; uaNote: string };
  benches: BenchSummary[];
  exportIo: Extra;
  directory: Extra | null;
  extrapolation: Extra;
};

type Item = { file: File; kind: FileKind };
type Log = (msg: string) => void;

function datasetStats(items: ReadonlyArray<Item>): DatasetStats {
  const out: DatasetStats = {};
  const kinds = new Set(items.map((i) => i.kind));
  for (const k of kinds) {
    const sizes = items.filter((i) => i.kind === k).map((i) => i.file.size / 1048576);
    const d = dist(sizes);
    out[k] = { count: sizes.length, totalMB: round(d.total), p50MB: d.p50, p95MB: d.p95 };
  }
  return out;
}

/** First `limit` items of each kind (limit 0 = all). */
function perKind(items: ReadonlyArray<Item>, limit: number): Item[] {
  if (limit <= 0) return [...items];
  const seen = new Map<FileKind, number>();
  return items.filter((i) => {
    const n = (seen.get(i.kind) ?? 0) + 1;
    seen.set(i.kind, n);
    return n <= limit;
  });
}

class Run {
  readonly benches: BenchSummary[] = [];
  readonly phases: PhaseTiming[] = [];
  readonly mem = new MemoryMonitor();
  /** Raw per-file results by bench name (stay in memory; never exported). */
  readonly raw = new Map<string, FileResult[]>();
  constructor(
    readonly pool: WorkerPool,
    readonly log: Log,
  ) {}

  async bench(
    name: string,
    items: ReadonlyArray<Item>,
    task: (api: Remote<BenchApi>, item: Item) => Promise<FileResult>,
  ): Promise<FileResult[]> {
    if (items.length === 0) return [];
    this.mem.setPhase(name);
    this.log(`▶ ${name}: ${items.length} files`);
    const t0 = performance.now();
    const results = await this.pool.map(
      items,
      task,
      (d, n) => {
        if (d % 50 === 0 || d === n) this.log(`  ${name} ${d}/${n}`);
      },
      (it, err): FileResult => {
        this.log(`  ${name}: ${err.message} — worker replaced, bench continues`);
        return {
          ok: false,
          ms: 0,
          bytes: it.file.size,
          group: it.kind,
          error: 'WorkerCrash',
          facts: {},
        };
      },
    );
    const wall = performance.now() - t0;
    this.phases.push({
      phase: name,
      wallMs: round(wall),
      files: items.length,
      workers: this.pool.size,
    });
    this.benches.push(...summarize(name, results, wall, this.pool.size));
    this.raw.set(name, results);
    return results;
  }
}

async function heicInfo(
  pool: WorkerPool,
  items: ReadonlyArray<Item>,
  caps: Capabilities,
): Promise<Extra> {
  const first = items.find((i) => i.kind === 'heic');
  const api = pool.apis[0];
  const out: Extra = { 'ImageDecoder image/heic': caps['ImageDecoder image/heic'] ?? null };
  out.nativeCreateImageBitmap = first && api ? await api.heicNative(first.file) : null;
  // Always load libheif once: verifies the lazy wasm path works in this browser and records its cost.
  if (api) {
    const lib = await api.libheifLoad().catch(() => null);
    out.libheifLoadMs =
      lib?.loadMs === null || lib?.loadMs === undefined ? null : round(lib.loadMs);
    out.libheifVersion = lib?.version ?? 'load-failed';
    const wc = first ? await api.heicWebCodecsProbe(first.file).catch(() => null) : null;
    out.webCodecsHevcItemDecode = wc?.ok ?? null;
    out.webCodecsHevcCodec = wc?.codec ?? null;
    out.webCodecsHevcMainFallback = wc?.mainFallback ?? null;
  }
  const path: HeicPath =
    out.nativeCreateImageBitmap === true
      ? 'native'
      : out.webCodecsHevcItemDecode === true
        ? 'webcodecs'
        : 'libheif';
  out.pipelineHeicPath = path;
  return out;
}

async function exportPhase(
  run: Run,
  photos: ReadonlyArray<Item>,
  heicNative: boolean,
): Promise<Blob[]> {
  // HEIC without native support goes through libheif (full decode → crop → encode), like production would.
  if (photos.length === 0) return [];
  const items = Array.from({ length: EXPORT_SLIDES }, (_, i) => photos[i % photos.length] as Item);
  const jpegs: Blob[] = [];
  await run.bench('encode', items, async (api, it) => {
    const r = await api.encodeSlide(it.file, it.kind, heicNative);
    if (r.jpeg) jpegs.push(r.jpeg);
    return r.result;
  });
  return jpegs;
}

/** p50 of a numeric fact over all groups of a bench (raw per-file values). */
function factP50(run: Run, bench: string, fact: string): number | null {
  const values = (run.raw.get(bench) ?? [])
    .map((r) => r.facts[fact])
    .filter((v): v is number => typeof v === 'number');
  return values.length ? dist(values).p50 : null;
}

function extrapolateVideo(run: Run, out: Extra): void {
  const meta = factP50(run, 'video', 'metaMs');
  if (meta === null) return;
  const poster = factP50(run, 'video', 'posterMs') ?? 0;
  out.videoMetaP50Ms = meta;
  out.videoPosterP50Ms = poster;
  // Same pool size as the photo benches; posters only for decodable clips (others cost ≈ meta).
  out.videoEstSecPer100 = round((100 * (meta + poster)) / run.pool.size / 1000);
}

function extrapolate(run: Run, photos: number, exportIo: Extra): Extra {
  const wall = (name: string): number | null =>
    run.phases.find((p) => p.phase === name)?.wallMs ?? null;
  const out: Extra = {};
  const pipe = wall('pipeline');
  if (pipe !== null && photos > 0) {
    const perSec = (photos * 1000) / pipe;
    out.pipelinePhotosPerSec = round(perSec, 2);
    out.pipelineEst1000PhotosSec = round(1000 / perSec);
    out.pipelineShareOf5MinBudgetPct = round((100 * (1000 / perSec)) / 300); // prd 5: ≤ 5 min / 1000 photos
  }
  const enc = wall('encode');
  const zipMs = typeof exportIo.zipToBlobMs === 'number' ? exportIo.zipToBlobMs : null;
  if (enc !== null) {
    out.export100SlidesEncodeSec = round(enc / 1000);
    if (zipMs !== null) out.export100SlidesTotalSec = round((enc + zipMs) / 1000); // prd 5: ≤ 60 s
  }
  extrapolateVideo(run, out);
  out.workerCrashes = run.pool.crashes;
  return out;
}

async function runPhotoBenches(
  run: Run,
  opts: RunOptions,
  photos: Item[],
  heicPath: HeicPath,
): Promise<void> {
  const has = (b: BenchId): boolean => opts.benches.includes(b);
  if (has('hash')) await run.bench('hash', photos, (api, it) => api.hash(it.file, it.kind));
  if (has('exif')) await run.bench('exif', photos, (api, it) => api.exif(it.file, it.kind));
  if (has('thumb')) await run.bench('thumb', photos, (api, it) => api.thumb(it.file, it.kind));
  if (has('decode256'))
    await run.bench('decode256', photos, (api, it) => api.decode(it.file, it.kind, 256));
  if (has('decode256low'))
    await run.bench('decode256low', photos, (api, it) => api.decode(it.file, it.kind, 256, 'low'));
  if (has('decode512'))
    await run.bench('decode512', photos, (api, it) => api.decode(it.file, it.kind, 512));
  if (has('decodeFull')) {
    await run.bench('decodeFull', perKind(photos, opts.fullDecodeLimit), (api, it) =>
      api.decode(it.file, it.kind, null),
    );
  }
  if (has('libheif')) {
    const heics = perKind(
      photos.filter((p) => p.kind === 'heic'),
      opts.fullDecodeLimit,
    );
    await run.bench('libheif', heics, (api, it) => api.libheif(it.file));
  }
  if (has('heicWebCodecs')) {
    const heics = perKind(
      photos.filter((p) => p.kind === 'heic'),
      opts.fullDecodeLimit,
    );
    await run.bench('heicWebCodecs', heics, (api, it) => api.heicWebCodecs(it.file));
  }
  if (has('pipeline'))
    await run.bench('pipeline', photos, (api, it) => api.pipeline(it.file, it.kind, heicPath));
}

export async function runAll(
  files: ReadonlyArray<File>,
  opts: RunOptions,
  caps: Capabilities,
  log: Log,
): Promise<{ report: RunReport; jpegs: Blob[] }> {
  const classified = files.map((file) => ({ file, kind: kindOf(file.name) }));
  const ignored = {
    system: classified.filter((i) => i.kind === 'system').length,
    other: classified.filter((i) => i.kind === 'other').length,
  };
  const all = classified.filter((i) => i.kind !== 'other' && i.kind !== 'system');
  const items = opts.sampleLimit > 0 ? all.slice(0, opts.sampleLimit) : all;
  const photos = items.filter((i) => isPhoto(i.kind));
  const videos = items.filter((i) => isVideo(i.kind));
  const pool = new WorkerPool(opts.workers);
  const run = new Run(pool, log);
  run.mem.start();
  try {
    const heic = await heicInfo(pool, items, caps);
    const heicNative = heic.nativeCreateImageBitmap === true;
    const heicPath = heic.pipelineHeicPath as HeicPath;
    log(`HEIC native: ${String(heic.nativeCreateImageBitmap)}, pipeline HEIC path: ${heicPath}`);
    await runPhotoBenches(run, opts, photos, heicPath);
    if (opts.benches.includes('video'))
      await run.bench('video', videos, (api, it) => api.video(it.file, it.kind));
    const jpegs = opts.benches.includes('encode') ? await exportPhase(run, photos, heicNative) : [];
    let exportIo: Extra = {};
    if (opts.benches.includes('zip') && jpegs.length) {
      run.mem.setPhase('zip');
      log(`▶ zip: ${jpegs.length} JPEGs`);
      exportIo = await benchZip(jpegs);
    }
    run.mem.setPhase('done');
    const { mode, ...settings } = opts;
    const report: RunReport = {
      spike: 'T2-images',
      reportVersion: 1,
      mode,
      date: new Date().toISOString().slice(0, 10),
      settings,
      capabilities: caps,
      heic,
      dataset: datasetStats(items),
      ignored,
      phases: run.phases,
      memory: run.mem.samples(),
      memoryPeak: run.mem.overallPeakMB(),
      benches: run.benches,
      exportIo,
      directory: null,
      extrapolation: extrapolate(run, photos.length, exportIo),
    };
    return { report, jpegs };
  } finally {
    run.mem.stop();
    pool.terminate();
  }
}
