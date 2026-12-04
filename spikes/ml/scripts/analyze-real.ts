/**
 * Headless "Analyze" run on a real folder (product owner machine): starts the spike's dev server,
 * picks `--folder` through the folder input, ticks the requested embedding variants and clicks
 * Analyze. Writes the aggregates from `window.__SPIKE_ANALYZE__` to `--out` (JSON). No labelling.
 *
 *   node scripts/analyze-real.ts --folder ../../fixtures/private/trip \
 *     --out ../../fixtures/private/results/ml-analyze-chromium.json \
 *     [--variants clip-b32-openai:quantized,clip-b32-openai:fp16] [--ep auto|wasm|webgpu]
 *     [--channel chromium|msedge|chrome] [--limit 1000] [--headed]
 *
 * PRIVACY: aggregates only (counts, timings). Page errors are printed through a name scrubber.
 */
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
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
    const browser = await chromium.launch({
      headless: !values.headed,
      ...(values.channel === 'chromium' ? {} : { channel: values.channel }),
      args: ['--enable-unsafe-webgpu'],
    });
    try {
      const page = await browser.newPage();
      page.on('console', (m) => {
        if (m.type() === 'error') console.error('[page]', scrub(m.text()));
      });
      await page.goto(`http://127.0.0.1:${String(PORT)}/`);
      await page.waitForFunction(
        () => document.getElementById('status')?.textContent?.startsWith('Ready.') ?? false,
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
      await page.setInputFiles('input[type=file][webkitdirectory]', values.folder);
      console.log('picked:', scrub((await page.textContent('#status')) ?? ''));
      const t0 = Date.now();
      await page.getByRole('button', { name: 'Analyze', exact: true }).click();
      await page.waitForFunction(
        () => {
          const s = document.getElementById('status')?.textContent ?? '';
          return s.startsWith('Done:') || s.startsWith('Error') || s === 'E_CANCELLED';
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
        browser: `${values.channel} ${browser.version()}`,
        headless: !values.headed,
        variants: [...wanted],
        ep: values.ep,
        aggregates: agg,
      };
      mkdirSync(dirname(values.out), { recursive: true });
      writeFileSync(values.out, JSON.stringify(out, null, 1));
      console.log(JSON.stringify(out, null, 1));
    } finally {
      await browser.close();
    }
  } finally {
    server.kill();
  }
}

await main();
process.exit(0);
