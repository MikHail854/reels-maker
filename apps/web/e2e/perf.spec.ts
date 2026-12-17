/**
 * Performance on a real trip folder (prd §5), opt-in: skipped unless `PERF_TRIP_DIR` points to a
 * folder (e.g. `fixtures/private/trip/<trip>`; never committed). The folder is only read (picked
 * through the folder input), never written. Measures:
 * - full analysis: «Начать» → review (cold cache, fresh browser context);
 * - re-open: reload → pick the same folder → review (analysis cache, prd 3.9.1);
 * - rebuild: «Подобрать другие кадры» click → plan rendered (prd 3.9.4, 3.22.6.5);
 * - export: ZIP of the carousels (carousel size 10) → «Готово», normalized per slide;
 * - memory: peak of `performance.measureUserAgentSpecificMemory()` (page + workers, needs
 *   cross-origin isolation), peak main-thread JS heap (CDP `Performance.getMetrics`) and peak
 *   working set of the Playwright browser processes (Windows only, `Get-Process`).
 * Results (numbers only — no file names, places or coordinates) are printed and attached as
 * `perf.json`; record them in `docs/perf.md`.
 *
 *   PERF_TRIP_DIR=<folder> [PERF_HEADED=1] npx playwright test apps/web/e2e/perf.spec.ts
 */
import { execFile } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { type CDPSession, expect, type Page, test } from '@playwright/test';

import type { DebugTarget } from '../src/debug/debugMode';
import { withoutDirectoryPicker } from './fixtures/app';

const TRIP_DIR = process.env['PERF_TRIP_DIR'] ?? '';
const execFileAsync = promisify(execFile);

// Headless Chromium falls back to SwiftShader (software WebGL) unless the GPU is enabled
// explicitly; the export renders slides with WebGL2, so measure on the real GPU (PERF_GPU=0: off).
const GPU_ARGS =
  process.env['PERF_GPU'] === '0'
    ? []
    : ['--enable-gpu', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])];
test.use({ headless: process.env['PERF_HEADED'] !== '1', launchOptions: { args: GPU_ARGS } });

const PHOTO_EXT = /\.(jpe?g|heic|heif|png|webp)$/i;
const VIDEO_EXT = /\.(mp4|mov|m4v)$/i;

type FolderStats = { files: number; photos: number; videos: number; bytes: number };

function countFiles(dir: string, acc: FolderStats = { files: 0, photos: 0, videos: 0, bytes: 0 }) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      countFiles(path, acc);
      continue;
    }
    acc.files += 1;
    acc.bytes += statSync(path).size;
    if (PHOTO_EXT.test(entry.name)) acc.photos += 1;
    if (VIDEO_EXT.test(entry.name)) acc.videos += 1;
  }
  return acc;
}

/** Peak private bytes per Chromium process type (+ `total` = sum over all processes). */
type ProcessMemory = Record<string, number>;

/**
 * Private bytes (commit) of the Playwright-launched browser processes by type (Windows only,
 * `Win32_Process`): `renderer` = the page + its dedicated workers, `gpu-process`, `utility`,
 * `browser`; `total` = their sum. Null elsewhere or on failure.
 */
async function browserMemory(): Promise<ProcessMemory | null> {
  if (process.platform !== 'win32') return null;
  const script = [
    'Get-CimInstance Win32_Process -Filter "ExecutablePath like \'%ms-playwright%\'"',
    "ForEach-Object { $t = if ($_.CommandLine -match '--type=([a-z-]+)') { $Matches[1] } else { 'browser' }; $t + ' ' + [string]$_.PrivatePageCount }",
  ].join(' | ');
  try {
    const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-Command', script]);
    const byType: ProcessMemory = { total: 0 };
    for (const line of stdout.trim().split(/\r?\n/)) {
      const [type, value] = line.trim().split(' ');
      const bytes = Number(value);
      if (type === undefined || !Number.isFinite(bytes)) continue;
      byType[type] = Math.max(byType[type] ?? 0, bytes); // largest process of the type
      byType['total'] = (byType['total'] ?? 0) + bytes;
    }
    return byType['total'] === 0 ? null : byType;
  } catch {
    return null;
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Samples memory every ~second until stopped; keeps the peaks per phase. */
function memorySampler(page: Page, cdp: CDPSession) {
  let peak: Record<string, number> = {};
  const raise = (key: string, bytes: number): void => {
    peak[key] = Math.max(peak[key] ?? 0, bytes);
  };
  let running = true;
  const processes = async (): Promise<void> => {
    while (running) {
      const { metrics } = await cdp.send('Performance.getMetrics').catch(() => ({ metrics: [] }));
      raise('mainJsHeap', metrics.find((m) => m.name === 'JSHeapUsedSize')?.value ?? 0);
      const mem = await browserMemory();
      for (const [type, bytes] of Object.entries(mem ?? {})) raise(`private.${type}`, bytes);
      await pause(500);
    }
  };
  /** Page + workers JS memory; -1 = API unavailable (stops sampling it). */
  const uaSpecific = async (): Promise<void> => {
    while (running) {
      const bytes = await page
        .evaluate(async () => {
          const perf = performance as Performance & {
            measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }>;
          };
          if (!globalThis.crossOriginIsolated || !perf.measureUserAgentSpecificMemory) return -1;
          return (await perf.measureUserAgentSpecificMemory()).bytes;
        })
        .catch(() => 0); // navigation in between
      if (bytes < 0) return;
      raise('uaSpecificJs', bytes);
      await pause(2000);
    }
  };
  const loops = Promise.all([processes(), uaSpecific()]);
  return {
    /** Peaks (MiB) since the previous call, then starts a new phase. */
    takePeak: (): Record<string, number> => {
      const mib = Object.fromEntries(
        Object.entries(peak).map(([k, v]) => [k, Math.round(v / 2 ** 20)]),
      );
      peak = {};
      return mib;
    },
    stop: async () => {
      running = false;
      await loops;
    },
  };
}

async function pickFolderAndRun(page: Page): Promise<number> {
  await page.getByTestId('input-folder').setInputFiles(TRIP_DIR);
  await expect(page.getByTestId('picked-count')).toBeVisible({ timeout: 120_000 });
  const started = Date.now();
  await page.getByTestId('start').click();
  await expect(page.getByTestId('screen-review')).toBeVisible({ timeout: 60 * 60_000 });
  return Date.now() - started;
}

/**
 * Click → handler (synchronous rebuild) → the next frame after React commits. The button lives in
 * the trip settings popover (prd 3.22.6.5), opened first (not timed).
 */
async function rebuildMs(page: Page): Promise<number> {
  await page.locator('[data-testid="trip-settings"]:visible').first().click();
  await expect(page.getByTestId('rebuild')).toBeVisible();
  return page.evaluate(async () => {
    const button = document.querySelector<HTMLButtonElement>('[data-testid="rebuild"]');
    if (!button) throw new Error('rebuild button not found');
    const t0 = performance.now();
    button.click();
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
    return performance.now() - t0;
  });
}

test.describe('performance (prd §5)', () => {
  test.skip(TRIP_DIR === '', 'opt-in: set PERF_TRIP_DIR to a trip folder');
  test.describe.configure({ timeout: 3 * 60 * 60_000 });

  test('measures analysis, re-open, rebuild, export and memory on the trip folder', async ({
    page,
    context,
    browser,
  }, testInfo) => {
    if (process.env['PERF_ANALYSIS_ONLY'] === '1') {
      await withoutDirectoryPicker(page);
      await page.goto('/?debug=1');
      const elapsedMs = await pickFolderAndRun(page);
      await expect(page.getByTestId('error-blocking')).toHaveCount(0);
      const timings = await page.evaluate(
        () => (window as Window & DebugTarget).__tripPackDebug?.()?.timings,
      );
      expect(timings).toBeDefined();
      console.log(JSON.stringify({ elapsedMs, timings }));
      await testInfo.attach('analysis-timings.json', {
        body: JSON.stringify({ elapsedMs, timings }, null, 2),
        contentType: 'application/json',
      });
      return;
    }
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    await withoutDirectoryPicker(page); // no native folder dialog in the run
    await page.goto('/');
    const env = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      const ext = gl?.getExtension('WEBGL_debug_renderer_info');
      return {
        userAgent: navigator.userAgent,
        cores: navigator.hardwareConcurrency,
        deviceMemoryGb: (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? null,
        gpu: gl && ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : null,
      };
    });
    const sampler = memorySampler(page, cdp);

    const analysisMs = await pickFolderAndRun(page);
    const analysisPeak = sampler.takePeak();
    const chapters = Number(await page.getByTestId('review-chapters').getAttribute('data-count'));
    await expect(page.getByTestId('error-blocking')).toHaveCount(0);
    const warnings = await page
      .getByTestId('warning')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-code')));

    const rebuilds: number[] = [];
    for (let i = 0; i < 5; i++) rebuilds.push(await rebuildMs(page));

    await page.getByTestId('save-all').click();
    // prd §5 measures the carousel slides (the save has no originals since prd 3.22.7.5).
    const slides = Number(await page.getByTestId('save-all-summary').getAttribute('data-slides'));
    const carousels = Number(
      await page.getByTestId('save-all-summary').getAttribute('data-carousels'),
    );
    const downloading = page.waitForEvent('download', { timeout: 60 * 60_000 });
    const exportStarted = Date.now();
    await page.getByTestId('save-all-start').click();
    await expect(page.getByTestId('save-all-done')).toBeVisible({ timeout: 60 * 60_000 });
    const exportMs = Date.now() - exportStarted;
    await (await downloading).delete();
    const exportPeak = sampler.takePeak();

    await page.reload();
    const reopenMs = await pickFolderAndRun(page);
    await sampler.stop();
    const reopenPeak = sampler.takePeak();

    const trip = countFiles(TRIP_DIR);
    const mb = (b: number) => Math.round(b / 2 ** 20);
    const result = {
      env: { ...env, browserVersion: browser.version(), platform: process.platform },
      trip: {
        files: trip.files,
        photos: trip.photos,
        videos: trip.videos,
        sizeMb: mb(trip.bytes),
        chapters,
        warnings,
      },
      analysisSec: analysisMs / 1000,
      analysisSecPer1000Photos: (analysisMs / 1000 / Math.max(1, trip.photos)) * 1000,
      reopenSec: reopenMs / 1000,
      rebuildMs: rebuilds.map(Math.round),
      export: {
        carousels,
        slides,
        sec: exportMs / 1000,
        secPer100Slides: (exportMs / 1000 / Math.max(1, slides)) * 100,
      },
      peakMemoryMb: { analysis: analysisPeak, rebuildAndExport: exportPeak, reopen: reopenPeak },
    };
    console.log(JSON.stringify(result, null, 2));
    await testInfo.attach('perf.json', {
      body: JSON.stringify(result, null, 2),
      contentType: 'application/json',
    });
  });
});
