/**
 * Headless synthetic baseline: starts the Vite dev server, opens the page in a Playwright browser,
 * runs the synthetic mode and writes JSON + Markdown into spikes/images/results/ (git-ignored).
 *
 *   node run-headless.ts [chromium|msedge|chrome] [photoCount] [--headed]
 *
 * `chromium` needs `pnpm exec playwright install chromium`; `msedge`/`chrome` use the installed browser.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

type SpikeHook = {
  ready: Promise<unknown>;
  runSynthetic: (o: { count: number }) => Promise<unknown>;
  toMarkdown: (r: unknown) => string;
};

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const channel = args[0] ?? 'chromium';
const count = Number(args[1] ?? 100);
const headed = process.argv.includes('--headed');

const server = await createServer({
  root: here,
  configFile: join(here, 'vite.config.ts'),
  logLevel: 'warn',
});
await server.listen();
const url = server.resolvedUrls?.local[0];
if (!url) throw new Error('vite did not report a URL');

const browser = await chromium.launch({
  headless: !headed,
  ...(channel === 'chromium' ? {} : { channel }),
});
try {
  const page = await browser.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error' || m.text().startsWith('[spike]')) console.error(`[page] ${m.text()}`);
  });
  await page.goto(url);
  await page.waitForFunction(() => '__spike' in window);
  const { report, md } = await page.evaluate(async (n) => {
    const s = (window as unknown as { __spike: SpikeHook }).__spike;
    await s.ready;
    const r = await s.runSynthetic({ count: n });
    return { report: r, md: s.toMarkdown(r) };
  }, count);
  const outDir = join(here, 'results');
  mkdirSync(outDir, { recursive: true });
  const base = join(outDir, `synthetic-${channel}-${new Date().toISOString().slice(0, 10)}`);
  writeFileSync(`${base}.json`, JSON.stringify(report, null, 2));
  writeFileSync(`${base}.md`, md);
  console.log(md);
  console.log(`\nwritten: ${base}.json / .md`);
} finally {
  // Bounded cleanup: a pending measureUserAgentSpecificMemory() or Vite's HMR socket can stall close().
  const bounded = (p: Promise<unknown>): Promise<unknown> =>
    Promise.race([p.catch(() => undefined), new Promise((r) => setTimeout(r, 5000))]);
  console.error('closing browser…');
  await bounded(browser.close());
  console.error('closing server…');
  await bounded(server.close());
}
// Vite's watcher/HMR handles can keep the event loop alive after close(); this is a one-shot script.
process.exit(0);
