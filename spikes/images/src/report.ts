/** Markdown rendering of a RunReport (aggregates only — safe to paste into docs/spikes/images.md). */
import type { RunReport } from './runner';
import type { BenchSummary, Extra, FactAgg } from './types';

export function factText(agg: FactAgg): string {
  if (agg.kind === 'num') return `p50 ${agg.dist.p50} / p95 ${agg.dist.p95} (n=${agg.dist.n})`;
  if (agg.kind === 'bool') return `${agg.truePct}% true (n=${agg.n})`;
  return Object.entries(agg.counts)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k}: ${v}`)
    .join(', ');
}

function table(
  head: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string | number | boolean | null>>,
): string {
  const esc = (v: string | number | boolean | null): string =>
    String(v ?? 'n/a')
      .split('|')
      .join('\\|');
  return [
    `| ${head.join(' | ')} |`,
    `|${head.map(() => '---').join('|')}|`,
    ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`),
  ].join('\n');
}

function extraTable(title: string, extra: Extra | null): string {
  if (!extra || Object.keys(extra).length === 0) return '';
  return `\n### ${title}\n\n${table(['metric', 'value'], Object.entries(extra))}\n`;
}

export function topErrors(b: BenchSummary): string {
  return Object.entries(b.errors)
    .sort((x, y) => y[1] - x[1])
    .slice(0, 3)
    .map(([k, v]) => `${v}× ${k}`)
    .join('; ');
}

export function toMarkdown(r: RunReport): string {
  const caps = r.capabilities;
  const parts: string[] = [];
  parts.push(`## T2 results — ${r.mode} — ${r.date}`);
  parts.push(
    `\n- UA: \`${String(caps.userAgent)}\`\n- cores ${String(caps.hardwareConcurrency)}, deviceMemory ${String(caps.deviceMemoryGB)} GB, crossOriginIsolated ${String(caps.crossOriginIsolated)}`,
  );
  parts.push(
    `- settings: workers ${r.settings.workers}, sample limit ${r.settings.sampleLimit}, full-decode sample ${r.settings.fullDecodeLimit}`,
  );
  parts.push(
    `- memory peak: main JS heap ${String(r.memoryPeak.mainHeap)} MB, measureUserAgentSpecificMemory ${String(r.memoryPeak.ua)} MB (${r.memoryPeak.uaNote})`,
  );
  parts.push(
    `\n### Dataset\n\n${table(
      ['kind', 'files', 'total MB', 'p50 MB', 'p95 MB'],
      Object.entries(r.dataset).map(([k, d]) => [k, d.count, d.totalMB, d.p50MB, d.p95MB]),
    )}

Ignored: ${r.ignored.system} system files (AppleDouble \`._*\`, .DS_Store), ${r.ignored.other} unsupported files.`,
  );
  parts.push(extraTable('HEIC path', r.heic));
  parts.push(
    `\n### Benchmarks (ms per file, ok files only)\n\n_est. group files/s = workers × 1000 / mean ms of the group; bench files/s and MB/s = wall clock of the whole bench (all groups together)._\n\n${table(
      [
        'bench',
        'group',
        'n',
        'ok %',
        'p50',
        'p95',
        'max',
        'wall s',
        'est. group files/s',
        'bench files/s',
        'bench MB/s',
        'errors',
      ],
      r.benches.map((b) => [
        b.bench,
        b.group,
        b.n,
        b.okPct,
        b.ms.p50,
        b.ms.p95,
        b.ms.max,
        (b.wallMs / 1000).toFixed(1),
        b.estFilesPerSec,
        b.benchFilesPerSec,
        b.benchMbPerSec,
        topErrors(b),
      ]),
    )}`,
  );
  parts.push(
    `\n### Facts\n\n${table(
      ['bench', 'group', 'fact', 'value'],
      r.benches.flatMap((b) =>
        Object.entries(b.facts).map(([k, a]) => [b.bench, b.group, k, factText(a)]),
      ),
    )}`,
  );
  parts.push(extraTable('Export I/O (ZIP)', r.exportIo));
  parts.push(extraTable('Directory export', r.directory));
  parts.push(extraTable('Extrapolation vs prd §5 targets', r.extrapolation));
  parts.push(
    `\n### Memory per phase (MB)\n\n${table(
      ['phase', 'main heap peak', 'UA memory peak'],
      r.memory.map((m) => [m.phase, m.mainHeapPeakMB, m.uaMemoryMB]),
    )}`,
  );
  parts.push(
    `\n### Capabilities\n\n${table(
      ['capability', 'value'],
      Object.entries(caps).filter(([k]) => k !== 'userAgent'),
    )}\n`,
  );
  return parts.join('\n');
}
