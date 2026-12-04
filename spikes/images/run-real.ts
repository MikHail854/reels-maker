/**
 * Real trip set run (product owner machine): starts the Vite dev server, opens the spike page in a
 * Playwright browser, picks `<folder>` via the folder input, clicks "Run on selected files" and
 * saves the aggregated report + a peak-memory note:
 *
 *   node run-real.ts <chromium|msedge|chrome> <folder> <outDir> [--headed]
 *
 * → <outDir>/images-<channel>.{md,json} and <outDir>/images-<channel>-memory.txt
 *
 * PRIVACY: the report holds aggregates only (counts, p50/p95, sizes). This script never prints
 * file names: page console errors are passed through a name scrubber.
 *
 * Memory: Windows only — samples the whole process tree of the launched browser every 2 s via
 * `Win32_Process`: roots = browser processes (chrome/msedge/headless shell) whose parent is THIS
 * node process, plus all their descendants (renderer, GPU, utility; workers live in the renderer).
 * Reports the peak sum of private bytes and of working sets. A user's own browser is not counted.
 *
 * The browser is started with `chromium.launch` (local pipe), not launchServer+connect: over a
 * connection Playwright copies every file passed to setInputFiles into %TEMP%
 * (playwright-artifacts-*) — a full copy of the trip set.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const [channel = 'chromium', folder = '', outDir = ''] = args;
const headed = process.argv.includes('--headed');
if (!folder || !outDir) {
  console.error('usage: node run-real.ts <chromium|msedge|chrome> <folder> <outDir> [--headed]');
  process.exit(2);
}

const SAMPLE_MS = 2000;
const MB = 1048576;

/** Removes anything that looks like a file name or path from page messages. */
function scrub(text: string): string {
  return text
    .replace(/[A-Za-z]:[\\/][^\s'"]*/g, '<path>')
    .replace(/[^\s'"/\\]+\.(heic|heif|jpe?g|png|webp|dng|mov|mp4|m4v)\b/gi, '<file>')
    .slice(0, 200);
}

type MemPeak = {
  privateMB: number;
  workingSetMB: number;
  processes: number;
  samples: number;
  /** Current bench phase (polled from the page log) and the private-bytes peak per phase. */
  phase: string;
  byPhase: Map<string, number>;
};

/** One long-lived PowerShell that prints "<privateBytes> <workingSetBytes> <count>" per sample. */
function startTreeSampler(parentPid: number, peak: MemPeak): ChildProcess | null {
  if (process.platform !== 'win32') return null;
  const script = `
$parent = ${String(parentPid)}
while ($true) {
  $all = Get-CimInstance Win32_Process -Property Name,ProcessId,ParentProcessId,PrivatePageCount,WorkingSetSize
  $kids = @{}
  foreach ($p in $all) { $k = [int]$p.ParentProcessId; if (-not $kids.ContainsKey($k)) { $kids[$k] = @() }; $kids[$k] += $p }
  $queue = New-Object System.Collections.Queue; $seen = @{}
  if ($kids.ContainsKey($parent)) { foreach ($c in $kids[$parent]) { if ($c.Name -match '^(chrome|msedge|chrome-headless-shell|headless_shell)[.]exe$') { $queue.Enqueue($c) } } }
  $priv = 0; $ws = 0; $n = 0
  while ($queue.Count -gt 0) {
    $p = $queue.Dequeue(); $id = [int]$p.ProcessId
    if ($seen.ContainsKey($id)) { continue }; $seen[$id] = 1
    $priv += [double]$p.PrivatePageCount; $ws += [double]$p.WorkingSetSize; $n++
    if ($kids.ContainsKey($id)) { foreach ($c in $kids[$id]) { $queue.Enqueue($c) } }
  }
  [Console]::Out.WriteLine("$priv $ws $n"); [Console]::Out.Flush()
  Start-Sleep -Milliseconds ${String(SAMPLE_MS)}
}`;
  const ps = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (ps.stdout) {
    createInterface({ input: ps.stdout }).on('line', (line) => {
      const [priv, ws, n] = line.trim().split(/\s+/).map(Number);
      if (!n || priv === undefined || ws === undefined) return;
      peak.samples++;
      peak.privateMB = Math.max(peak.privateMB, Math.round(priv / MB));
      peak.workingSetMB = Math.max(peak.workingSetMB, Math.round(ws / MB));
      peak.processes = Math.max(peak.processes, n);
      const privMB = Math.round(priv / MB);
      peak.byPhase.set(peak.phase, Math.max(peak.byPhase.get(peak.phase) ?? 0, privMB));
    });
  }
  return ps;
}

type Hook = { ready: Promise<unknown> };

const bounded = (p: Promise<unknown>): Promise<unknown> =>
  Promise.race([p.catch(() => undefined), new Promise((r) => setTimeout(r, 5000))]);

const server = await createServer({
  root: here,
  configFile: join(here, 'vite.config.ts'),
  logLevel: 'warn',
});
await server.listen();
const url = server.resolvedUrls?.local[0];
if (!url) throw new Error('vite did not report a URL');

const peak: MemPeak = {
  privateMB: 0,
  workingSetMB: 0,
  processes: 0,
  samples: 0,
  phase: 'startup',
  byPhase: new Map(),
};
const browser = await chromium.launch({
  headless: !headed,
  ...(channel === 'chromium' ? {} : { channel }),
});
const sampler = startTreeSampler(process.pid, peak);
const t0 = Date.now();
try {
  const ctx = await browser.newContext({ acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') console.error(`[page] ${scrub(m.text())}`);
  });
  page.on('pageerror', (e) => console.error(`[pageerror] ${scrub(String(e))}`));
  await page.goto(url);
  await page.waitForFunction(() => '__spike' in window);
  await page.evaluate(() => (window as unknown as { __spike: Hook }).__spike.ready);
  await page.setInputFiles('#folder', folder);
  console.log('dataset:', await page.textContent('#dataset'));
  await page.click('#runReal');
  // Tag memory samples with the bench phase: the page log prints "▶ <bench>: N files".
  const phaseTimer = setInterval(() => {
    page
      .evaluate(() => {
        const lines = (document.getElementById('log')?.textContent ?? '').split('\n');
        const last = lines.filter((l) => l.includes('▶')).pop() ?? '';
        return /▶ (\w+)/.exec(last)?.[1] ?? 'setup';
      })
      .then((p) => {
        peak.phase = p;
      })
      .catch(() => undefined);
  }, 1000);
  await page.waitForFunction(
    () =>
      !(document.getElementById('dlMd') as HTMLButtonElement).disabled ||
      document.getElementById('status')?.textContent === 'failed',
    null,
    { timeout: 0, polling: 2000 },
  );
  clearInterval(phaseTimer);
  const status = (await page.textContent('#status')) ?? '';
  if (status === 'failed') throw new Error('run failed (see page log)');
  mkdirSync(outDir, { recursive: true });
  for (const [id, ext] of [
    ['#dlMd', 'md'],
    ['#dlJson', 'json'],
  ] as const) {
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click(id)]);
    await dl.saveAs(join(outDir, `images-${channel}.${ext}`));
  }
  const ua = await page.evaluate(() => navigator.userAgent);
  const note = [
    `browser: ${channel} (${headed ? 'headed' : 'headless'}, Playwright) — ${ua}`,
    `wall: ${String(Math.round((Date.now() - t0) / 1000))} s`,
    `status: ${status}`,
    `peak memory of the browser process tree (main + all descendants, Win32_Process every ${String(SAMPLE_MS / 1000)} s, ${String(peak.samples)} samples):`,
    `  private bytes (sum): ${String(peak.privateMB)} MB`,
    `  working set (sum, includes shared pages counted per process): ${String(peak.workingSetMB)} MB`,
    `  max processes in tree: ${String(peak.processes)}`,
    `  private bytes peak per phase (MB): ${[...peak.byPhase].map(([k, v]) => `${k} ${String(v)}`).join(', ')}`,
    '',
  ].join('\n');
  writeFileSync(join(outDir, `images-${channel}-memory.txt`), note);
  console.log(note);
} finally {
  sampler?.kill();
  await bounded(browser.close());
  await bounded(server.close());
}
// Vite's watcher/HMR handles can keep the event loop alive after close(); this is a one-shot script.
process.exit(0);
