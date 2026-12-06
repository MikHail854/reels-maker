/**
 * Regression check: re-analysis is not re-labelling. Labels (localStorage, keyed by the local item id,
 * exported with a salted id) must still match every item after "Clear embedding cache" + Analyze and
 * after "Clear IndexedDB cache" + Analyze, with the same salt.
 *
 *   node scripts/labels-survive.ts --folder ../../fixtures/private/trip --profile <tmp dir> [--channel chrome]
 *
 * Uses a throwaway persistent profile (its localStorage gets a few test labels). Prints counts and
 * booleans only (PRIVACY). Exit code 1 on failure.
 */
import { chromium, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 5181;
const LABELS_KEY = 'trip-pack-spike-ml-labels-v1';

const { values } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== '--'),
  options: {
    folder: { type: 'string' },
    profile: { type: 'string' },
    channel: { type: 'string', default: 'chromium' },
    limit: { type: 'string', default: '1000' },
  },
});

type LabelCounts = {
  dupReviewed: number;
  dupReviewedMatched: number;
  junk: number;
  junkMatched: number;
};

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

async function status(page: Page): Promise<string> {
  return (await page.textContent('#status')) ?? '';
}

/** Loads the page, picks the folder, optionally clears a cache, runs Analyze (WASM, OpenAI int8 only). */
async function analyze(page: Page, clear: string | null): Promise<LabelCounts> {
  await page.goto(`http://127.0.0.1:${String(PORT)}/`);
  await page.waitForFunction(
    () => document.getElementById('status')?.textContent?.startsWith('Готово к работе.') ?? false,
    null,
    { timeout: 120_000 },
  );
  for (const box of await page.locator('input[id^="use-"]').all())
    if (!(await box.isDisabled()))
      await box.setChecked((await box.getAttribute('id')) === 'use-clip-b32-openai-quantized');
  await page.fill('#limit', values.limit);
  await page.selectOption('#ep', 'wasm');
  await page.setInputFiles('input[type=file][webkitdirectory]', values.folder ?? '');
  if (clear) {
    await page.getByRole('button', { name: clear }).click();
    await page.waitForFunction(() =>
      /очищен/i.test(document.getElementById('status')?.textContent ?? ''),
    );
  }
  await page.getByRole('button', { name: 'Анализировать', exact: true }).click();
  await page.waitForFunction(
    () =>
      /^(Анализ завершён:|Ошибка|Остановлено)/.test(
        document.getElementById('status')?.textContent ?? '',
      ),
    null,
    { timeout: 0, polling: 1000 },
  );
  if (!(await status(page)).startsWith('Анализ завершён:')) throw new Error('Analyze failed');
  return page.evaluate(
    () =>
      (window as Window & { __SPIKE_ANALYZE__?: { labels: LabelCounts } }).__SPIKE_ANALYZE__
        ?.labels as LabelCounts,
  );
}

const salt = (page: Page): Promise<string> =>
  page.evaluate(
    (k) => (JSON.parse(localStorage.getItem(k) ?? '{}') as { salt?: string }).salt ?? '',
    LABELS_KEY,
  );

/** Counts of the labels stored in localStorage (no ids). */
function stored(
  page: Page,
): Promise<Record<'dupReviewed' | 'clusters' | 'junk' | 'junkSampled', number>> {
  return page.evaluate((k) => {
    const s = JSON.parse(localStorage.getItem(k) ?? '{}') as Record<
      string,
      Record<string, unknown>
    >;
    const n = (f: string): number => Object.keys(s[f] ?? {}).length;
    return {
      dupReviewed: n('reviewed'),
      clusters: n('cluster'),
      junk: n('junk'),
      junkSampled: n('junkSampled'),
    };
  }, LABELS_KEY);
}

/** Labels a few items through the real UI: "✓ Все — один и тот же кадр" on 3 duplicate groups, "Нормальное фото" on 5 junk sample cards. */
async function labelSome(page: Page): Promise<void> {
  await page.getByRole('button', { name: '3 · Дубликаты' }).click();
  for (let i = 0; i < 3; i++) {
    const btn = page
      .locator('.strip:not(.done)')
      .first()
      .getByRole('button', { name: '✓ Все — один и тот же кадр' });
    if ((await btn.count()) === 0) break;
    await btn.click();
  }
  await page.getByRole('button', { name: '4 · Брак' }).click();
  const oks = page.getByRole('button', { name: 'Нормальное фото', exact: true });
  for (let i = 0; i < 5 && i < (await oks.count()); i++) await oks.nth(i).click();
}

async function main(): Promise<void> {
  if (!values.folder || !values.profile) throw new Error('--folder and --profile are required');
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
    { cwd: ROOT, stdio: ['ignore', 'ignore', 'ignore'] },
  );
  let pass: boolean;
  try {
    await waitForServer(`http://127.0.0.1:${String(PORT)}/`, 60_000);
    const context = await chromium.launchPersistentContext(values.profile, {
      headless: true,
      ...(values.channel === 'chromium' ? {} : { channel: values.channel }),
    });
    try {
      const page = await context.newPage();
      await analyze(page, null);
      await labelSome(page);
      const salt0 = await salt(page);
      const before = await stored(page);
      const afterEmb = await analyze(page, 'Очистить кэш эмбеддингов');
      const saltEmb = await salt(page);
      const afterAll = await analyze(page, 'Очистить кэш IndexedDB (характеристики + эмбеддинги)');
      const saltAll = await salt(page);
      const full = (c: LabelCounts): boolean =>
        c.dupReviewed === before.dupReviewed &&
        c.junk === before.junk &&
        c.dupReviewedMatched === c.dupReviewed &&
        c.junkMatched === c.junk;
      // Partial resets (Export tab, confirm dialog accepted): each drops only its own labels.
      page.on('dialog', (d) => void d.accept());
      await page.getByRole('button', { name: '5 · Экспорт' }).click();
      await page.getByRole('button', { name: 'Сбросить только разметку дубликатов' }).click();
      const afterDupReset = await stored(page);
      await page.getByRole('button', { name: 'Сбросить только разметку брака' }).click();
      const afterJunkReset = await stored(page);
      const saltReset = await salt(page);
      const resetsOk =
        afterDupReset.dupReviewed === 0 &&
        afterDupReset.clusters === 0 &&
        afterDupReset.junk === before.junk &&
        afterJunkReset.junk === 0 &&
        afterJunkReset.junkSampled === 0 &&
        saltReset === salt0;
      const ok =
        resetsOk &&
        before.dupReviewed > 0 &&
        before.junk > 0 &&
        full(afterEmb) &&
        full(afterAll) &&
        salt0 !== '' &&
        salt0 === saltEmb &&
        salt0 === saltAll;
      console.log(
        JSON.stringify(
          {
            labelledBefore: before,
            afterClearEmbeddings: afterEmb,
            afterClearAll: afterAll,
            saltUnchanged: salt0 === saltEmb && salt0 === saltAll,
            afterDupReset,
            afterJunkReset,
            resetsOk,
            pass: ok,
          },
          null,
          1,
        ),
      );
      pass = ok;
    } finally {
      await context.close();
    }
  } finally {
    server.kill();
  }
  process.exit(pass ? 0 : 1);
}

await main();
