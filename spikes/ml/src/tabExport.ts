/** Tab 5: reproducible calibration export (salted ids; no names, paths, GPS or absolute times). */
import { ANALYSIS_VERSION, DUP_WINDOWS_SEC } from './config';
import { asyncHandler, h, setStatus } from './dom';
import { candidatePairs } from './dups';
import { downloadJson, exportId, resetDupLabels, resetJunkLabels, resetLabels } from './labels';
import { aestheticScore, cosine, zeroShot } from './scoring';
import { modelKeys, state } from './state';
import { benchEnv } from './tabSpeed';

export async function buildExport(): Promise<Record<string, unknown>> {
  const salt = state.labels.salt;
  const hid = new Map<string, string>();
  for (const it of state.items) hid.set(it.id, await exportId(salt, it.id));
  const keys = modelKeys();
  const H = (id: string): string => hid.get(id) ?? '?';
  const items = state.items.map((it) => {
    const zs: Record<string, unknown> = {};
    const aesthetic: Record<string, number> = {};
    for (const k of keys) {
      const e = state.emb.get(k)?.get(it.id);
      const modelId = k.split(':')[0] ?? '';
      const ps = state.prompts.get(modelId);
      if (e && ps)
        zs[k] = {
          centroid: zeroShot(e, ps, 'centroid'),
          sumPrompts: zeroShot(e, ps, 'sum-prompts'),
        };
      const headId = state.models.find((m) => m.id === modelId)?.aestheticHead;
      const head = headId ? state.heads.get(headId) : undefined;
      if (e && head) aesthetic[k] = aestheticScore(e, head);
    }
    const {
      id,
      ext,
      isPng,
      hasMake,
      timeSource,
      tier1Source,
      sharpness,
      exposure,
      colorfulness,
      meanLuma,
      clippedFraction,
      faces,
    } = it;
    return {
      id: H(id),
      ext,
      isPng,
      hasMake,
      timeSource,
      tier1Source,
      sharpness,
      exposure,
      colorfulness,
      meanLuma,
      clippedFraction,
      faces,
      zeroShot: zs,
      aesthetic,
      junkLabel: state.labels.junk[id] ?? null,
      junkSampled: state.labels.junkSampled[id] === true,
    };
  });
  const base = state.items.map((it) => ({
    id: it.id,
    timeMs: it.timeMs,
    dHash: it.dHash,
    emb: null,
  }));
  const pairs = candidatePairs(base, Math.max(...DUP_WINDOWS_SEC)).map((p) => {
    const a = state.items[p.a];
    const b = state.items[p.b];
    const cos: Record<string, number> = {};
    for (const k of keys) {
      const ea = a ? state.emb.get(k)?.get(a.id) : undefined;
      const eb = b ? state.emb.get(k)?.get(b.id) : undefined;
      if (ea && eb) cos[k] = Number(cosine(ea, eb).toFixed(5));
    }
    return {
      a: H(a?.id ?? ''),
      b: H(b?.id ?? ''),
      dtSec: Number(p.dtSec.toFixed(1)),
      ham: p.ham,
      cos,
    };
  });
  const clusters: Record<string, string> = {};
  for (const [id, c] of Object.entries(state.labels.cluster)) if (hid.has(id)) clusters[H(id)] = c;
  return {
    schema: 'trip-pack/t3-calibration@1',
    analysisVersion: ANALYSIS_VERSION,
    env: await benchEnv(),
    counts: {
      items: state.items.length,
      decodeFailed: state.errors.length,
      otherFilesSkipped: state.skippedOther,
    },
    models: keys,
    // EP that produced each model's vectors (+ requested order, int8-on-WebGPU block) and the
    // validity self-check; tools/ml/calibrate.py reads both (optional, ANALYSIS_VERSION ≥ 3).
    embRuns: Object.fromEntries(
      [...state.embRuns.entries()].map(([k, r]) => [
        k,
        {
          ep: r.ep,
          requestedEps: r.requestedEps,
          blockedWebGpu: r.blockedWebGpu,
          threads: r.threads,
          cached: r.cached,
        },
      ]),
    ),
    validity: Object.fromEntries(state.validity),
    items,
    dupPairs: pairs,
    dupLabels: {
      clusters,
      reviewed: Object.keys(state.labels.reviewed)
        .filter((id) => hid.has(id))
        .map(H),
    },
    bench: state.bench,
    warnings: state.warnings,
  };
}

export function renderExport(root: HTMLElement, rerender: () => void): void {
  root.replaceChildren(
    h(
      'p',
      {},
      'The export contains salted item ids, per-photo metrics, zero-shot scores, pair similarities (time differences only) and your labels. No file names, paths, GPS, absolute timestamps or images.',
    ),
    h(
      'p',
      {},
      h(
        'button',
        {
          onclick: asyncHandler(async () => {
            downloadJson(
              `t3-calibration-${new Date().toISOString().slice(0, 10)}.json`,
              await buildExport(),
            );
            setStatus('Exported.');
          }),
        },
        'Export calibration JSON',
      ),
      ' ',
      h(
        'button',
        {
          onclick: asyncHandler(async () => {
            downloadJson('t3-bench.json', { ...state.bench, env: await benchEnv() });
          }),
        },
        'Export benchmark JSON',
      ),
      ' ',
      h(
        'button',
        {
          onclick: () => {
            if (confirm('Delete all duplicate and junk labels on this device?')) {
              state.labels = resetLabels();
              rerender();
            }
          },
        },
        'Reset labels',
      ),
      ' ',
      h(
        'button',
        {
          onclick: () => {
            const n = Object.keys(state.labels.reviewed).length;
            if (
              confirm(
                `Delete ALL duplicate labels (${String(n)} reviewed photos and their clusters)? Junk labels are kept.`,
              )
            ) {
              resetDupLabels(state.labels);
              rerender();
            }
          },
        },
        'Reset duplicate labels only',
      ),
      ' ',
      h(
        'button',
        {
          onclick: () => {
            const n = Object.keys(state.labels.junk).length;
            if (
              confirm(
                `Delete ALL junk labels (${String(n)} photos, incl. random-sample flags)? Duplicate labels are kept.`,
              )
            ) {
              resetJunkLabels(state.labels);
              rerender();
            }
          },
        },
        'Reset junk labels only',
      ),
    ),
    h(
      'p',
      { class: 'muted' },
      `Labels: ${String(Object.keys(state.labels.junk).length)} junk, ${String(Object.keys(state.labels.reviewed).length)} reviewed for duplicates.`,
    ),
  );
}
