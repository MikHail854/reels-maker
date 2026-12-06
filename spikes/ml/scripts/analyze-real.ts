/**
 * Headless "Analyze" run on a real folder (product owner machine): starts the spike's dev server,
 * picks `--folder` through the folder input, ticks the requested embedding variants and clicks
 * Analyze. Writes the aggregates from `window.__SPIKE_ANALYZE__` to `--out` (JSON). No labelling.
 *
 *   node scripts/analyze-real.ts --folder ../../fixtures/private/trip \
 *     --out ../../fixtures/private/results/ml-analyze-chromium.json \
 *     [--variants clip-b32-openai:quantized,clip-b32-openai:fp16] [--ep auto|wasm|webgpu]
 *     [--channel chromium|msedge|chrome] [--limit 1000] [--headed] [--allow-webgpu]
 *     [--subset all|heic|other] [--profile <dir>] [--clear-emb] [--export <calibration.json>]
 *
 * --profile: persistent browser profile (IndexedDB feature cache survives between runs; keep it in a
 *   temp/git-ignored dir). --clear-emb: click "Clear embedding cache" before Analyze.
 * --subset heic|other: pick only HEIC/HEIF or only non-HEIC photos (through the multi-file input).
 * Uses chromium.launch / launchPersistentContext (local) only: launchServer/connect would copy the
 * picked files into %TEMP%.
 *
 * PRIVACY: aggregates only (counts, timings). Page errors are printed through a name scrubber.
 */
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 5180;

const { values } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== '--'),
  options: {
    folder: { type: 'string' },
    out: { type: 'string' },
    variants: { type: 'string', default: 'clip-b32-openai:quantized,clip-b32-openai:fp16' },
    ep: { type: 'string', default: 'auto' },
    channel: { type: 'string', default: 'chromium' },
    limit: { type: 'string', default: '1000' },
    headed: { type: 'boolean', default: false },
    'allow-webgpu': { type: 'boolean', default: false },
    subset: { type: 'string', default: 'all' },
    profile: { type: 'string' },
    'clear-emb': { type: 'boolean', default: false },
    export: { type: 'string' },
  },
});

function scrub(text: string): string {
  return text
    .replace(/[A-Za-z]:[\\/][^\s'"]*/g, '<path>')
    .replace(/[^\s'"/\\]+\.(heic|heif|jpe?g|png|webp|dng|mov|mp4)\b/gi, '<file>')
    .slice(0, 200);
}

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

async function main(): Promise<void> {
  if (!values.folder || !values.out) throw new Error('--folder and --out are required');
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
    const launch = {
      headless: !values.headed,
      ...(values.channel === 'chromium' ? {} : { channel: values.channel }),
      args: ['--enable-unsafe-webgpu'],
    };
    const browser = values.profile ? null : await chromium.launch(launch);
    const context = browser
      ? await browser.newContext()
      : await chromium.launchPersistentContext(values.profile ?? '', launch);
    const version = browser?.version() ?? 'persistent profile';
    try {
      const page = await context.newPage();
      page.on('console', (m) => {
        if (m.type() === 'error') console.error('[page]', scrub(m.text()));
      });
      await page.goto(`http://127.0.0.1:${String(PORT)}/`);
      await page.waitForFunction(
        () =>
          document.getElementById('status')?.textContent?.startsWith('Готово к работе.') ?? false,
        null,
        { timeout: 120_000 },
      );
      const wanted = new Set(values.variants.split(','));
      for (const box of await page.locator('input[id^="use-"]').all()) {
        const id = (await box.getAttribute('id')) ?? '';
        const key = id.replace(/^use-/, '').replace(/-([a-z0-9]+)$/, ':$1');
        if (await box.isDisabled()) continue;
        await box.setChecked(wanted.has(key));
      }
      await page.fill('#limit', values.limit);
      await page.selectOption('#ep', values.ep);
      await page.setChecked('#allow-webgpu', values['allow-webgpu']);
      if (values.subset === 'all') {
        await page.setInputFiles('input[type=file][webkitdirectory]', values.folder);
      } else {
        const heic = (f: string): boolean => ['.heic', '.heif'].includes(extname(f).toLowerCase());
        const folder = values.folder;
        const files = readdirSync(folder, { recursive: true, withFileTypes: true })
          .filter((d) => d.isFile() && heic(d.name) === (values.subset === 'heic'))
          .map((d) => join(d.parentPath, d.name));
        await page.setInputFiles('input[type=file][multiple]:not([webkitdirectory])', files);
      }
      if (values['clear-emb']) {
        await page.getByRole('button', { name: 'Очистить кэш эмбеддингов', exact: true }).click();
        await page.waitForFunction(
          () =>
            document.getElementById('status')?.textContent?.startsWith('Кэш эмбеддингов') ?? false,
        );
      }
      console.log('picked:', scrub((await page.textContent('#status')) ?? ''));
      const t0 = Date.now();
      await page.getByRole('button', { name: 'Анализировать', exact: true }).click();
      await page.waitForFunction(
        () => {
          const s = document.getElementById('status')?.textContent ?? '';
          return (
            s.startsWith('Анализ завершён:') ||
            s.startsWith('Ошибка') ||
            s.startsWith('Остановлено')
          );
        },
        null,
        { timeout: 0, polling: 2000 },
      );
      const status = (await page.textContent('#status')) ?? '';
      const agg = await page.evaluate(
        () => (window as Window & { __SPIKE_ANALYZE__?: unknown }).__SPIKE_ANALYZE__ ?? null,
      );
      const out = {
        status: scrub(status),
        wallSec: (Date.now() - t0) / 1000,
        browser: `${values.channel} ${version}`,
        headless: !values.headed,
        variants: [...wanted],
        ep: values.ep,
        allowWebGpu: values['allow-webgpu'],
        subset: values.subset,
        aggregates: agg,
      };
      if (values.export) {
        // Same file the owner gets from «5 · Экспорт» (salted ids, no names/paths); kept git-ignored.
        await page.getByRole('button', { name: '5 · Экспорт' }).click();
        const download = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Скачать файл калибровки (JSON)' }).click();
        mkdirSync(dirname(values.export), { recursive: true });
        await (await download).saveAs(values.export);
      }
      mkdirSync(dirname(values.out), { recursive: true });
      writeFileSync(values.out, JSON.stringify(out, null, 1));
      console.log(JSON.stringify(out, null, 1));
    } finally {
      await context.close();
      await browser?.close();
    }
  } finally {
    server.kill();
  }
}

await main();
process.exit(0);
