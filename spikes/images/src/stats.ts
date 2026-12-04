import type { BenchSummary, Dist, FactAgg, FactValue, FileResult } from './types';

/** Nearest-rank percentile on a sorted copy. */
export function percentile(sorted: ReadonlyArray<number>, p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

export function dist(values: ReadonlyArray<number>): Dist {
  const sorted = [...values].sort((a, b) => a - b);
  const total = sorted.reduce((s, v) => s + v, 0);
  return {
    n: sorted.length,
    p50: round(percentile(sorted, 50)),
    p95: round(percentile(sorted, 95)),
    max: round(sorted[sorted.length - 1] ?? 0),
    mean: round(sorted.length ? total / sorted.length : 0),
    total: round(total),
  };
}

export function round(v: number, digits = 1): number {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
}

function aggregateFact(values: ReadonlyArray<FactValue>): FactAgg | null {
  const present = values.filter((v): v is number | boolean | string => v !== null);
  if (present.length === 0) return null;
  if (present.every((v) => typeof v === 'number')) {
    return { kind: 'num', dist: dist(present) };
  }
  if (present.every((v) => typeof v === 'boolean')) {
    const t = present.filter((v) => v).length;
    return { kind: 'bool', n: present.length, truePct: round((100 * t) / present.length) };
  }
  const counts: Record<string, number> = {};
  for (const v of present) counts[String(v)] = (counts[String(v)] ?? 0) + 1;
  return { kind: 'str', n: present.length, counts };
}

function aggregateFacts(results: ReadonlyArray<FileResult>): Record<string, FactAgg> {
  const keys = new Set<string>();
  for (const r of results) for (const k of Object.keys(r.facts)) keys.add(k);
  const out: Record<string, FactAgg> = {};
  for (const k of [...keys].sort()) {
    const agg = aggregateFact(results.map((r) => r.facts[k] ?? null));
    if (agg) out[k] = agg;
  }
  return out;
}

/** Groups per-file results by `group` and summarizes each group. */
export function summarize(
  bench: string,
  results: ReadonlyArray<FileResult>,
  wallMs: number,
  workers: number,
): BenchSummary[] {
  const groups = new Map<string, FileResult[]>();
  for (const r of results) {
    const g = r.group ?? 'all';
    const list = groups.get(g);
    if (list) list.push(r);
    else groups.set(g, [r]);
  }
  const totalBytes = results.reduce((s, r) => s + r.bytes, 0);
  const filesPerSec = wallMs > 0 ? round((results.length * 1000) / wallMs, 2) : 0;
  const mbPerSec = wallMs > 0 ? round(totalBytes / 1048576 / (wallMs / 1000), 1) : 0;
  return [...groups.entries()].map(([group, rs]) => {
    const ok = rs.filter((r) => r.ok);
    const errors: Record<string, number> = {};
    for (const r of rs)
      if (!r.ok) errors[r.error ?? 'unknown'] = (errors[r.error ?? 'unknown'] ?? 0) + 1;
    const msDist = dist(ok.map((r) => r.ms));
    return {
      bench,
      group,
      n: rs.length,
      ok: ok.length,
      failed: rs.length - ok.length,
      okPct: round((100 * ok.length) / rs.length),
      errors,
      ms: msDist,
      wallMs: round(wallMs),
      benchFilesPerSec: filesPerSec,
      benchMbPerSec: mbPerSec,
      // Per-group estimate: all workers busy with this group's files only.
      estFilesPerSec: msDist.mean > 0 ? round((workers * 1000) / msDist.mean, 2) : 0,
      facts: aggregateFacts(rs),
    };
  });
}

/** Sanitizes an error into a short category without file names (privacy). */
export function errorCategory(e: unknown, fileName?: string): string {
  let name = 'Error';
  let message = String(e);
  if (e instanceof DOMException || e instanceof Error) {
    name = e.name;
    message = e.message;
  }
  if (fileName) message = message.split(fileName).join('<file>');
  // Drop anything that looks like a path.
  message = message.replace(/[A-Za-z]:\\[^\s]*|\/[^\s]*\.[A-Za-z0-9]{2,5}/g, '<path>');
  return `${name}: ${message.slice(0, 90)}`;
}
