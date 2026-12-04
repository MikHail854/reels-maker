/**
 * Headless speed baseline (T3): starts the spike's Vite dev server, opens `?autobench=1` in Playwright
 * Chromium on synthetic images, and writes results/bench-<timestamp>.json (git-ignored) + a summary.
 *
 *   npx -y pnpm@10.34.9 --filter @trip-pack/spike-ml bench -- --n 40 --eps wasm,webgpu --threads 1,4 \
 *     --variants quantized,fp16 [--verify-variants quantized,fp16] [--verify-eps wasm,webgpu]
 *     [--channel chromium|chrome|msedge] [--headed]
 *
 * Runs as TypeScript via Node's type stripping (Node ≥ 22.18). Uses the `@playwright/test` devDependency;
 * needs `npx -y pnpm@10.34.9 exec playwright install chromium` once.
 */
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 5179;

const { values } = parseArgs({
  // pnpm forwards a literal `--` separator; drop it so the options after it are parsed.
  args: process.argv.slice(2).filter((a) => a !== '--'),
  options: {
    n: { type: 'string', default: '40' },
    eps: { type: 'string', default: 'wasm,webgpu' },
    threads: { type: 'string', default: '1,4' },
    variants: { type: 'string', default: 'quantized' },
    models: { type: 'string' },
    faces: { type: 'string', default: '1' },
    verify: { type: 'string', default: '1' },
    'verify-variants': { type: 'string', default: 'quantized,fp16' },
    'verify-eps': { type: 'string', default: 'wasm' },
    gol: { type: 'string', default: 'all' },
    channel: { type: 'string', default: 'chromium' },
    headed: { type: 'boolean', default: false },
  },
});

async function waitForServer(url: string, timeoutMs: number): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`dev server did not start: ${url}`);
}

type Stats = { meanMs: number; medianMs: number; p95Ms: number };
type EmbedRow = {
  model: string;
  variant: string;
  ep: string;
  threads: number;
  ok: boolean;
  error?: string;
  fileMb: number;
  fetchMs: number;
  sessionMs: number;
  firstRunMs: number;
  preprocess: Stats;
  infer: Stats;
  imagesPerSec: number;
};
type FaceRow = {
  task: string;
  ok: boolean;
  error?: string;
  initMs: number;
  perImage: Stats;
  facesFound: number;
};
type VerifyRow = {
  model: string;
  variant: string;
  ep?: string;
  image: string;
  direct: number;
  viaTier1: number;
  viaShort224: number;
  pythonZs: string;
  oursZs: string;
};
type Bench = {
  env: Record<string, unknown>;
  embed: EmbedRow[];
  faces: FaceRow[];
  verify: VerifyRow[];
};

function summarize(b: Bench): string {
  const f = (x: number): string => x.toFixed(1);
  const lines = [
    '| model | variant | EP | threads | MB | session ms | 1st run ms | infer mean / p50 / p95 ms | preprocess ms | img/s |',
    '|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const r of b.embed) {
    lines.push(
      r.ok
        ? `| ${r.model} | ${r.variant} | ${r.ep} | ${String(r.threads)} | ${r.fileMb.toFixed(0)} | ${f(r.sessionMs)} | ${f(r.firstRunMs)} | ${f(r.infer.meanMs)} / ${f(r.infer.medianMs)} / ${f(r.infer.p95Ms)} | ${f(r.preprocess.meanMs)} | ${r.imagesPerSec.toFixed(1)} |`
        : `| ${r.model} | ${r.variant} | ${r.ep} | ${String(r.threads)} | ${r.fileMb.toFixed(0)} | FAILED: ${(r.error ?? '').slice(0, 160)} |||||`,
    );
  }
  lines.push(
    '',
    '| faces | init ms | ms/img mean / p50 / p95 | faces found |',
    '|---|---|---|---|',
  );
  for (const r of b.faces)
    lines.push(
      `| ${r.task} | ${f(r.initMs)} | ${f(r.perImage.meanMs)} / ${f(r.perImage.medianMs)} / ${f(r.perImage.p95Ms)} | ${String(r.facesFound)}${r.ok ? '' : ` FAILED ${r.error ?? ''}`} |`,
    );
  lines.push(
    '',
    '| verify | variant | EP | image | cos direct | cos via tier-1 (256 long) | cos via short-224 | python zs | browser zs |',
    '|---|---|---|---|---|---|---|---|---|',
  );
  for (const r of b.verify)
    lines.push(
      `| ${r.model} | ${r.variant} | ${r.ep ?? 'wasm'} | ${r.image} | ${r.direct.toFixed(4)} | ${r.viaTier1.toFixed(4)} | ${r.viaShort224.toFixed(4)} | ${r.pythonZs} | ${r.oursZs} |`,
    );
  return lines.join('\n');
}

async function main(): Promise<void> {
  // Vite 8 refuses a second dev server for the same project (command lock). The benchmark uses its own
  // port/host and must work while the owner keeps `pnpm dev` open, hence --bypass-lock.
  const server = spawn(
    process.execPath,
    [
      join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'),
      '--port',
      String(PORT),
      '--strictPort',
      '--host',
      '127.0.0.1',
      '--bypass-lock',
    ],
    { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] },
  );
  try {
    await waitForServer(`http://127.0.0.1:${String(PORT)}/`, 60_000);
    const browser = await chromium.launch({
      headless: !values.headed,
      ...(values.channel === 'chromium' ? {} : { channel: values.channel }),
      args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan'],
    });
    try {
      const page = await browser.newPage();
      page.on('console', (m) => {
        if (m.type() === 'error') console.error('[page]', m.text());
      });
      const q = new URLSearchParams({
        autobench: '1',
        n: values.n,
        eps: values.eps,
        threads: values.threads,
        variants: values.variants,
        faces: values.faces,
        verify: values.verify,
        verifyVariants: values['verify-variants'],
        verifyEps: values['verify-eps'],
        gol: values.gol,
      });
      if (values.models) q.set('models', values.models);
      await page.goto(`http://127.0.0.1:${String(PORT)}/?${q.toString()}`);
      await page.waitForFunction(() => document.title === 'BENCH DONE', null, {
        timeout: 60 * 60_000,
        polling: 1000,
      });
      const bench = (await page.evaluate(
        () => (window as Window & { __SPIKE_BENCH__?: unknown }).__SPIKE_BENCH__,
      )) as Bench;
      const browserVersion = browser.version();
      const out = {
        ...bench,
        env: {
          ...bench.env,
          browserVersion,
          headless: !values.headed,
          platform: process.platform,
          args: values,
        },
      };
      mkdirSync(join(ROOT, 'results'), { recursive: true });
      const file = join(
        ROOT,
        'results',
        `bench-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
      );
      writeFileSync(file, JSON.stringify(out, null, 1));
      console.log(`Chromium ${browserVersion} · ${JSON.stringify(bench.env)}\n`);
      console.log(summarize(bench));
      console.log(`\nwrote ${file}`);
    } finally {
      await browser.close();
    }
  } finally {
    server.kill();
  }
}

await main();
