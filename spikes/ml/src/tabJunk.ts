/** Tab 4: junk rules (prd 3.3) — flagged items per rule, owner labels, precision/recall per threshold. */
import { BLURRY_SWEEP, DARK_SWEEP, ZS_THRESHOLDS, type ZsLabel } from './config';
import { h, pct, table } from './dom';
import { percentile } from './imageMetrics';
import {
  classify,
  JUNK_LABELS,
  PRD_JUNK_PARAMS,
  scoreJunk,
  type JunkLabel,
  type JunkParams,
  type LabelScore,
  type TrueLabel,
} from './junk';
import { saveLabels } from './labels';
import { seededShuffle } from './rng';
import { aestheticNorm, aestheticScore, zeroShot } from './scoring';
import { openPreview } from './preview';
import { defaultModelKey, modelKeys, modelLabel, state, thumbUrl, type ModelKey } from './state';
import type { ItemRecord, ZsMode } from './types';

/** Labelling view defaults to the LOOSEST thresholds so stricter settings are covered by the same labels. */
const ui = {
  model: '' as ModelKey | 'none' | '',
  mode: 'centroid' as ZsMode,
  zs: Math.min(...ZS_THRESHOLDS),
  dark: Math.max(...DARK_SWEEP),
  blurry: Math.max(...BLURRY_SWEEP),
  sampleSeed: 1,
  shownPerRule: 60,
};
const TRUE_LABELS: readonly TrueLabel[] = ['ok', ...JUNK_LABELS];

let zsCache: { key: string; map: Map<string, Record<ZsLabel, number>> } | null = null;

function zsMap(): Map<string, Record<ZsLabel, number>> | null {
  if (!ui.model || ui.model === 'none') return null;
  const emb = state.emb.get(ui.model);
  const key = `${String(state.runId)}|${ui.model}|${ui.mode}|${String(state.items.length)}|${String(emb?.size ?? 0)}`;
  if (zsCache?.key === key) return zsCache.map;
  const ps = state.prompts.get(ui.model.split(':')[0] ?? '');
  if (!emb || !ps) return null;
  const map = new Map<string, Record<ZsLabel, number>>();
  for (const it of state.items) {
    const e = emb.get(it.id);
    if (e) map.set(it.id, zeroShot(e, ps, ui.mode));
  }
  zsCache = { key, map };
  return map;
}

function predict(
  zs: Map<string, Record<ZsLabel, number>> | null,
  p: JunkParams,
): Map<string, JunkLabel | null> {
  const p95 = percentile(
    state.items.map((i) => i.sharpness),
    0.95,
  ); // prd 3.3 sharpnessNorm
  return new Map(state.items.map((it) => [it.id, classify(it, zs?.get(it.id) ?? null, p95, p)]));
}

function truth(): Map<string, TrueLabel> {
  return new Map(Object.entries(state.labels.junk));
}

const sampledSet = (): Set<string> => new Set(Object.keys(state.labels.junkSampled));

const cell = (s: LabelScore): string =>
  `P ${pct(s.precision)} (labelled ${String(s.labelledPredicted)} of ${String(s.predicted)}) · R≈${pct(s.recall)} (FN≈${s.fnEst === null ? '?' : s.fnEst.toFixed(1)}, ${String(s.sampled)} sampled)`;

function scoreTables(zs: Map<string, Record<ZsLabel, number>> | null): HTMLElement {
  const t = truth();
  const smp = sampledSet();
  const view: JunkParams = { zs: ui.zs, darkExposure: ui.dark, blurrySharpnessNorm: ui.blurry };
  const byZs = ZS_THRESHOLDS.map((z) =>
    scoreJunk(predict(zs, { ...PRD_JUNK_PARAMS, zs: z }), t, smp),
  );
  const byDark = DARK_SWEEP.map(
    (d) => scoreJunk(predict(zs, { ...PRD_JUNK_PARAMS, darkExposure: d }), t, smp).dark,
  );
  const byBlur = BLURRY_SWEEP.map(
    (b) => scoreJunk(predict(zs, { ...PRD_JUNK_PARAMS, blurrySharpnessNorm: b }), t, smp).blurry,
  );
  const cur = scoreJunk(predict(zs, view), t, smp);
  return h(
    'div',
    {},
    h(
      'p',
      { class: 'muted' },
      `Labelled: ${String(t.size)} (${String(smp.size)} from random not-flagged samples). Precision = over labelled flagged photos only; recall ≈ stratified estimate (docs/spikes/ml.md). Tables use the PRD values for the parameters not being swept.`,
    ),
    table(
      ['label', ...ZS_THRESHOLDS.map((z) => `zero-shot ≥ ${String(z)}`), 'labelling view'],
      [...JUNK_LABELS, 'any' as const].map((l) => [
        l,
        ...byZs.map((s) => cell(s[l])),
        cell(cur[l]),
      ]),
    ),
    table(
      ['rule', ...DARK_SWEEP.map((d) => `exposure < ${String(d)}`)],
      [['dark', ...byDark.map(cell)]],
    ),
    table(
      ['rule', ...BLURRY_SWEEP.map((b) => `sharpNorm < ${String(b)}`)],
      [['blurry', ...byBlur.map(cell)]],
    ),
  );
}

function setLabel(
  id: string,
  l: TrueLabel | null,
  fromSample: boolean,
  rerender: () => void,
): void {
  if (l === null) delete state.labels.junk[id];
  else state.labels.junk[id] = l;
  if (fromSample && l !== null) state.labels.junkSampled[id] = true;
  if (l === null) delete state.labels.junkSampled[id];
  saveLabels(state.labels);
  rerender();
}

/** ✓ / ✗ (or ok) / true-class select + current label; shared by the thumbnail card and the preview. */
function labelControls(
  it: ItemRecord,
  flagged: JunkLabel | null,
  rerender: () => void,
): HTMLElement {
  const fromSample = flagged === null;
  const cur = state.labels.junk[it.id];
  return h(
    'span',
    {},
    flagged
      ? h(
          'button',
          {
            title: 'flag is correct',
            onclick: () => setLabel(it.id, flagged, fromSample, rerender),
          },
          '✓',
        )
      : null,
    h(
      'button',
      { title: 'not junk', onclick: () => setLabel(it.id, 'ok', fromSample, rerender) },
      flagged ? '✗' : 'ok',
    ),
    h(
      'select',
      {
        onchange: (e: Event) => {
          const v = (e.target as HTMLSelectElement).value;
          setLabel(it.id, v === '' ? null : (v as TrueLabel), fromSample, rerender);
        },
      },
      h('option', { value: '' }, '?'),
      ...TRUE_LABELS.map((l) => h('option', { value: l, selected: cur === l }, l)),
    ),
    h(
      'span',
      { class: `lbl ${cur === undefined ? 'muted' : cur === flagged ? 'ok' : 'bad'}` },
      cur ?? 'unlabelled',
    ),
  );
}

/** Thumbnail with label controls; clicking the image opens the full-size preview of `list`. */
function card(
  it: ItemRecord,
  caption: string,
  flagged: JunkLabel | null,
  list: readonly ItemRecord[],
  captionOf: (x: ItemRecord) => string,
  rerender: () => void,
): HTMLElement {
  const byId = new Map(list.map((x) => [x.id, x]));
  const open = (): void =>
    openPreview({
      ids: list.map((x) => x.id),
      index: list.indexOf(it),
      caption: (id) => {
        const x = byId.get(id);
        return x ? captionOf(x) : '';
      },
      actions: (id, refresh) => {
        const x = byId.get(id);
        return x
          ? labelControls(x, flagged, () => {
              rerender();
              refresh();
            })
          : null;
      },
    });
  return h(
    'span',
    { class: 'thumb' },
    h('img', {
      src: thumbUrl(it),
      alt: '',
      loading: 'lazy',
      title: 'Click: full-size preview',
      onclick: open,
    }),
    h('span', { class: 'lbl' }, caption),
    labelControls(it, flagged, rerender),
  );
}

function caption(it: ItemRecord, zs: Record<ZsLabel, number> | undefined): string {
  const z = zs
    ? `s${zs.screenshot.toFixed(2)} d${zs.document.toFixed(2)} a${zs.accidental.toFixed(2)} · `
    : '';
  return `${z}exp ${it.exposure.toFixed(2)} col ${it.colorfulness.toFixed(2)}`;
}

/** Unlabelled photos of a random not-flagged sample → `ok`, flagged as sampled (stratified recall, H2). */
function markSampleOk(sample: readonly ItemRecord[]): void {
  for (const it of sample) {
    if (state.labels.junk[it.id] !== undefined) continue;
    state.labels.junk[it.id] = 'ok';
    state.labels.junkSampled[it.id] = true;
  }
  saveLabels(state.labels);
}

function aestheticSection(): HTMLElement {
  const [id] = (ui.model || '').split(':');
  const m = state.models.find((x) => x.id === id);
  const head = m?.aestheticHead ? state.heads.get(m.aestheticHead) : undefined;
  const emb = ui.model && ui.model !== 'none' ? state.emb.get(ui.model) : undefined;
  if (!head || !emb)
    return h(
      'p',
      { class: 'muted' },
      'Aesthetic: no head for this embedding space (see docs/spikes/ml.md).',
    );
  const scored = state.items
    .flatMap((it) => {
      const e = emb.get(it.id);
      return e ? [{ it, s: aestheticScore(e, head) }] : [];
    })
    .sort((a, b) => b.s - a.s);
  const strip = (xs: typeof scored): HTMLElement =>
    h(
      'div',
      { class: 'thumbs' },
      ...xs.map(({ it, s }) =>
        h(
          'span',
          { class: 'thumb' },
          h('img', { src: thumbUrl(it), alt: '' }),
          h('span', { class: 'lbl' }, `${s.toFixed(2)} → ${aestheticNorm(s).toFixed(2)}`),
        ),
      ),
    );
  return h(
    'details',
    {},
    h('summary', {}, `Aesthetic sanity (${head.id}): top / bottom 12`),
    strip(scored.slice(0, 12)),
    strip(scored.slice(-12)),
  );
}

export function renderJunk(root: HTMLElement, rerender: () => void): void {
  if (state.items.length === 0) {
    root.replaceChildren(h('p', {}, 'Analyse a folder first (tab 1).'));
    return;
  }
  if (ui.model === '' || (ui.model !== 'none' && !state.emb.has(ui.model)))
    ui.model = defaultModelKey();
  const zs = zsMap();
  const pred = predict(zs, { zs: ui.zs, darkExposure: ui.dark, blurrySharpnessNorm: ui.blurry });
  const nonFlagged = seededShuffle(
    state.items.filter((it) => pred.get(it.id) === null),
    ui.sampleSeed,
  ).slice(0, 60);
  const sel = (
    label: string,
    values: readonly number[],
    cur: number,
    set: (v: number) => void,
  ): HTMLElement =>
    h(
      'label',
      {},
      `${label} `,
      h(
        'select',
        {
          onchange: (e: Event) => {
            set(Number((e.target as HTMLSelectElement).value));
            rerender();
          },
        },
        ...values.map((v) => h('option', { value: v, selected: v === cur }, String(v))),
      ),
    );
  root.replaceChildren(
    h(
      'fieldset',
      {},
      h('legend', {}, 'Setting'),
      h(
        'label',
        {},
        'embedding ',
        h(
          'select',
          {
            onchange: (e: Event) => {
              ui.model = (e.target as HTMLSelectElement).value as ModelKey;
              rerender();
            },
          },
          ...modelKeys().map((k) =>
            h('option', { value: k, selected: k === ui.model }, modelLabel(k)),
          ),
          h(
            'option',
            { value: 'none', selected: ui.model === 'none' },
            'none (no zero-shot, prd 3.2.6)',
          ),
        ),
      ),
      h(
        'label',
        {},
        'ensemble ',
        h(
          'select',
          {
            onchange: (e: Event) => {
              ui.mode = (e.target as HTMLSelectElement).value as ZsMode;
              rerender();
            },
          },
          h(
            'option',
            { value: 'centroid', selected: ui.mode === 'centroid' },
            'label centroid (mean of prompts)',
          ),
          h(
            'option',
            { value: 'sum-prompts', selected: ui.mode === 'sum-prompts' },
            'softmax over prompts, sum per label',
          ),
        ),
      ),
      h('span', {}, 'labelling view (default = loosest): '),
      sel('zero-shot ≥', ZS_THRESHOLDS, ui.zs, (v) => (ui.zs = v)),
      sel('dark exposure <', DARK_SWEEP, ui.dark, (v) => (ui.dark = v)),
      sel('blurry sharpNorm <', BLURRY_SWEEP, ui.blurry, (v) => (ui.blurry = v)),
    ),
    scoreTables(zs),
    ...JUNK_LABELS.map((l) => {
      const items = state.items.filter((it) => pred.get(it.id) === l);
      const labelled = items.filter((it) => state.labels.junk[it.id] !== undefined).length;
      // Seeded shuffle, not first-N-by-time: a partial review is then a random sample of the flagged set.
      const shown = seededShuffle(items, 1000 + JUNK_LABELS.indexOf(l)).slice(0, ui.shownPerRule);
      return h(
        'details',
        { open: items.length > 0 },
        h('summary', {}, `${l}: ${String(items.length)} flagged, ${String(labelled)} labelled`),
        h(
          'div',
          { class: 'thumbs' },
          ...shown.map((it) =>
            card(
              it,
              caption(it, zs?.get(it.id)),
              l,
              shown,
              (x) => caption(x, zs?.get(x.id)),
              rerender,
            ),
          ),
        ),
        items.length > ui.shownPerRule
          ? h(
              'button',
              {
                onclick: () => {
                  ui.shownPerRule += 60;
                  rerender();
                },
              },
              'Show more',
            )
          : '',
      );
    }),
    h(
      'details',
      { open: true },
      h('summary', {}, 'Random sample of NOT flagged photos (mark misses)'),
      h(
        'div',
        { class: 'thumbs' },
        ...nonFlagged.map((it) =>
          card(
            it,
            caption(it, zs?.get(it.id)),
            null,
            nonFlagged,
            (x) => caption(x, zs?.get(x.id)),
            rerender,
          ),
        ),
      ),
      h(
        'p',
        {},
        h(
          'button',
          {
            onclick: () => {
              markSampleOk(nonFlagged);
              rerender();
            },
          },
          'Mark unlabelled shown as ok',
        ),
        ' ',
        // Moving on implies "the rest of this sample is fine": otherwise n_sampled would contain only misses.
        h(
          'button',
          {
            onclick: () => {
              markSampleOk(nonFlagged);
              ui.sampleSeed++;
              rerender();
            },
          },
          'Another sample',
        ),
        h(
          'span',
          { class: 'muted' },
          ' "Another sample" first marks the still-unlabelled photos of this sample as ok — fix the real misses before clicking.',
        ),
      ),
    ),
    aestheticSection(),
  );
}
