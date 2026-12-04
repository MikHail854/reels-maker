/**
 * Tab 3: near-duplicate calibration (prd 3.4). The owner varies window / cosine / dHash, labels groups
 * (correct / split / wrong) and marks missed duplicates; pair-level precision/recall per setting.
 */
import { DUP_COSINES, DUP_HAMMINGS, DUP_WINDOWS_SEC, DUPS } from './config';
import { h, pct, table } from './dom';
import {
  candidatePairs,
  components,
  groupsOf,
  scoreDups,
  type DupItem,
  type DupSetting,
  type Pair,
} from './dups';
import {
  applyPartition,
  dupTruth,
  markReviewed,
  markSame,
  saveLabels,
  type PartitionResult,
} from './labels';
import { openPreview, type PreviewOptions } from './preview';
import { defaultModelKey, modelKeys, modelLabel, state, thumbUrl, type ModelKey } from './state';

const MAX_WINDOW = Math.max(...DUP_WINDOWS_SEC);
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Next state when clicking a photo in split mode: used letters, then one new letter, then '–' (unique). */
function nextLetter(letters: readonly (string | null)[], current: string | null): string | null {
  const used = [...new Set(letters.filter((l): l is string => l !== null))].sort();
  const fresh = [...ALPHABET].find((c) => !used.includes(c));
  const cycle: (string | null)[] = [...used, ...(fresh ? [fresh] : []), null];
  return cycle[(cycle.indexOf(current) + 1) % cycle.length] ?? null;
}

/** Applies a partition; on a contradiction with earlier labels asks before overriding (labels.ts M1). */
function partition(ids: readonly string[], letters: readonly (string | null)[]): void {
  const res: PartitionResult = applyPartition(state.labels, ids, letters);
  if (
    res === 'conflict' &&
    confirm(
      'Some photos OUTSIDE this group were earlier marked as duplicates of photos you now separate. Override? (they stay with the first part)',
    )
  ) {
    applyPartition(state.labels, ids, letters, true);
  }
}

const ui = {
  model: '' as ModelKey | 'none' | '',
  setting: { windowSec: DUPS.windowSec, cos: DUPS.cosine, ham: DUPS.hamming } as DupSetting,
  shownGroups: 40,
  split: null as { ids: string[]; letters: (string | null)[] } | null,
  browsePage: 0,
  selected: new Set<string>(),
  gridOpen: false,
  clustersOpen: false,
  shownClusters: 20,
};

let pairsCache: { key: string; items: DupItem[]; pairs: Pair[] } | null = null;

function dupItems(): { items: DupItem[]; pairs: Pair[] } {
  const emb0 = ui.model && ui.model !== 'none' ? state.emb.get(ui.model) : undefined;
  // runId: a re-run (e.g. another tier-1 mode) replaces items/embeddings; emb size: embeddings changed.
  const key = `${String(state.runId)}|${ui.model}|${String(state.items.length)}|${String(emb0?.size ?? 0)}`;
  if (pairsCache?.key === key) return pairsCache;
  const items = state.items.map((it) => ({
    id: it.id,
    timeMs: it.timeMs,
    dHash: it.dHash,
    emb: emb0?.get(it.id) ?? null,
  }));
  pairsCache = { key, items, pairs: candidatePairs(items, MAX_WINDOW) };
  return pairsCache;
}

function persist(rerender: () => void): void {
  saveLabels(state.labels);
  rerender();
}

/**
 * `onopen` = full-size preview (image click). `onclick` (split mode) takes the image click instead;
 * the preview then opens from the small ⤢ button.
 */
function thumb(
  idx: number,
  items: DupItem[],
  extra: {
    letter?: string | null;
    selected?: boolean;
    onclick?: () => void;
    onopen?: () => void;
    caption?: string;
    after?: HTMLElement;
  },
): HTMLElement {
  const it = state.items[idx];
  if (!it) return h('span');
  const prev = items[idx - 1];
  return h(
    'span',
    { class: `thumb${extra.selected ? ' selected' : ''}` },
    h('img', {
      src: thumbUrl(it),
      alt: '',
      loading: 'lazy',
      title: extra.onclick ? 'Click: cycle letter' : 'Click: full-size preview',
      onclick: extra.onclick ?? extra.onopen,
    }),
    extra.letter !== undefined ? h('span', { class: 'letter' }, extra.letter ?? '–') : null,
    extra.onclick && extra.onopen
      ? h('button', { class: 'pv-open', title: 'Full-size preview', onclick: extra.onopen }, '⤢')
      : null,
    h(
      'span',
      { class: 'lbl' },
      extra.caption ?? (prev ? `+${((it.timeMs - prev.timeMs) / 1000).toFixed(0)}s` : ''),
    ),
    extra.after ?? null,
  );
}

function dupCaption(id: string): string {
  const c = state.labels.cluster[id];
  return `${state.labels.reviewed[id] ? 'reviewed' : 'not reviewed'}${c ? ` · labelled cluster ${c}` : ''}`;
}

/** Opener for the preview over the photos `idxs` (item indices) with optional label actions. */
function previewer(
  idxs: readonly number[],
  items: DupItem[],
  actions?: PreviewOptions['actions'],
): (k: number) => () => void {
  const ids = idxs.map((i) => items[i]?.id ?? '');
  return (k) => () => {
    openPreview({ ids, index: k, caption: dupCaption, ...(actions ? { actions } : {}) });
  };
}

function controls(rerender: () => void): HTMLElement {
  const set = (patch: Partial<DupSetting>): void => {
    ui.setting = { ...ui.setting, ...patch };
    rerender();
  };
  const cosOff = ui.setting.cos === null;
  const hamOff = ui.setting.ham === null;
  return h(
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
            pairsCache = null;
            rerender();
          },
        },
        ...modelKeys().map((k) =>
          h('option', { value: k, selected: k === ui.model }, modelLabel(k)),
        ),
        h(
          'option',
          { value: 'none', selected: ui.model === 'none' },
          'none (dHash only, prd 3.2.6)',
        ),
      ),
    ),
    h(
      'label',
      {},
      'window ',
      h(
        'select',
        {
          onchange: (e: Event) => set({ windowSec: Number((e.target as HTMLSelectElement).value) }),
        },
        ...DUP_WINDOWS_SEC.map((w) =>
          h('option', { value: w, selected: w === ui.setting.windowSec }, `${String(w)} s`),
        ),
      ),
    ),
    h(
      'label',
      {},
      `cosine ≥ ${cosOff ? 'off' : (ui.setting.cos ?? 0).toFixed(2)} `,
      h('input', {
        type: 'range',
        min: 0.85,
        max: 0.98,
        step: 0.01,
        value: ui.setting.cos ?? 0.93,
        disabled: cosOff,
        oninput: (e: Event) => set({ cos: Number((e.target as HTMLInputElement).value) }),
      }),
      h('input', {
        type: 'checkbox',
        checked: cosOff,
        onchange: () => set({ cos: cosOff ? DUPS.cosine : null }),
      }),
      ' off',
    ),
    h(
      'label',
      {},
      `dHash ≤ ${hamOff ? 'off' : String(ui.setting.ham)} `,
      h('input', {
        type: 'range',
        min: 4,
        max: 14,
        step: 1,
        value: ui.setting.ham ?? 8,
        disabled: hamOff,
        oninput: (e: Event) => set({ ham: Number((e.target as HTMLInputElement).value) }),
      }),
      h('input', {
        type: 'checkbox',
        checked: hamOff,
        onchange: () => set({ ham: hamOff ? DUPS.hamming : null }),
      }),
      ' off',
    ),
  );
}

function grid(items: DupItem[], pairs: Pair[], rerender: () => void): HTMLElement {
  const truth = dupTruth(state.labels);
  const cosRows: (number | null)[] = [...DUP_COSINES, null];
  const hamCols: (number | null)[] = [...DUP_HAMMINGS, null];
  const body = cosRows.map((cos) =>
    h(
      'tr',
      {},
      h('th', {}, cos === null ? 'cos off' : `cos ≥ ${cos.toFixed(2)}`),
      ...hamCols.map((ham) => {
        if (cos === null && ham === null) return h('td', {}, '—');
        const s = scoreDups(
          items,
          components(items.length, pairs, { windowSec: ui.setting.windowSec, cos, ham }),
          truth,
        );
        const f1 =
          s.precision !== null && s.recall !== null && s.precision + s.recall > 0
            ? (2 * s.precision * s.recall) / (s.precision + s.recall)
            : null;
        const cur = cos === ui.setting.cos && ham === ui.setting.ham;
        return h(
          'td',
          {
            class: cur ? 'current' : '',
            title: `groups ${String(s.groups)}, reviewed ${String(s.reviewedGroups)}, pure ${String(s.pureGroups)}, TP pairs ${String(s.tp)}/${String(s.predPairs)}, true pairs ${String(s.truePairs)}`,
            style:
              f1 === null ? '' : `background: hsl(${String(Math.round(f1 * 120))} 60% 50% / 0.35)`,
            onclick: () => {
              ui.setting = { ...ui.setting, cos, ham };
              rerender();
            },
          },
          `P ${pct(s.precision)} R ${pct(s.recall)} · ${String(s.groups)}g`,
        );
      }),
    ),
  );
  return h(
    'table',
    { class: 'grid' },
    h(
      'thead',
      {},
      h(
        'tr',
        {},
        h('th', {}, `window ${String(ui.setting.windowSec)} s`),
        ...hamCols.map((x) => h('th', {}, x === null ? 'dHash off' : `dHash ≤ ${String(x)}`)),
      ),
    ),
    h('tbody', {}, ...body),
  );
}

function groupStrip(g: number[], items: DupItem[], rerender: () => void): HTMLElement {
  const ids = g.map((i) => items[i]?.id ?? '');
  const lab = state.labels;
  const reviewed = ids.every((id) => lab.reviewed[id]);
  const clusters = new Set(ids.map((id) => lab.cluster[id] ?? `self:${id}`));
  const verdict = reviewed
    ? clusters.size === 1
      ? 'correct'
      : clusters.size === ids.length
        ? 'all different'
        : 'split'
    : 'unlabelled';
  const splitting = ui.split && ui.split.ids.join() === ids.join() ? ui.split : null;
  const cycle = (k: number): void => {
    if (!splitting) return;
    splitting.letters[k] = nextLetter(splitting.letters, splitting.letters[k] ?? null);
  };
  // In split mode the preview shows the letter of the photo and cycles it like a thumbnail click.
  const open = previewer(
    g,
    items,
    splitting
      ? (id, refresh) => {
          const k = ids.indexOf(id);
          return h(
            'button',
            {
              title: 'cycle: used letters → a new letter → – (unique)',
              onclick: () => {
                cycle(k);
                rerender();
                refresh();
              },
            },
            `letter: ${splitting.letters[k] ?? '–'} (click to cycle)`,
          );
        }
      : undefined,
  );
  return h(
    'div',
    { class: `strip${reviewed ? ' done' : ''}` },
    ...g.map((idx, k) =>
      thumb(
        idx,
        items,
        splitting
          ? {
              letter: splitting.letters[k] ?? null,
              onopen: open(k),
              onclick: () => {
                cycle(k);
                rerender();
              },
            }
          : { onopen: open(k) },
      ),
    ),
    h(
      'div',
      {},
      h('div', { class: reviewed ? 'ok' : 'muted' }, `${String(g.length)} photos · ${verdict}`),
      splitting
        ? h(
            'span',
            {},
            h(
              'button',
              {
                onclick: () => {
                  partition(ids, splitting.letters);
                  ui.split = null;
                  persist(rerender);
                },
              },
              'Save split',
            ),
            h(
              'button',
              {
                onclick: () => {
                  ui.split = null;
                  rerender();
                },
              },
              'Cancel',
            ),
            h(
              'div',
              { class: 'muted' },
              'Click a photo to cycle: used letters → a new letter → – (unique). Same letter = duplicates.',
            ),
          )
        : h(
            'span',
            {},
            h(
              'button',
              {
                onclick: () => {
                  markSame(lab, ids);
                  persist(rerender);
                },
              },
              'Correct',
            ),
            ' ',
            h(
              'button',
              {
                onclick: () => {
                  ui.split = { ids, letters: ids.map(() => 'A') };
                  rerender();
                },
              },
              'Should split',
            ),
            ' ',
            h(
              'button',
              {
                onclick: () => {
                  partition(
                    ids,
                    ids.map(() => null),
                  );
                  persist(rerender);
                },
              },
              'Wrong',
            ),
          ),
    ),
  );
}

function browse(items: DupItem[], comp: Int32Array, rerender: () => void): HTMLElement {
  const PAGE = 60;
  const pages = Math.max(1, Math.ceil(items.length / PAGE));
  const start = ui.browsePage * PAGE;
  const idxs = Array.from({ length: Math.min(PAGE, items.length - start) }, (_, k) => start + k);
  const pageIds = idxs.map((i) => items[i]?.id ?? '');
  const toggle = (id: string): void => {
    if (ui.selected.has(id)) ui.selected.delete(id);
    else ui.selected.add(id);
  };
  const open = previewer(idxs, items, (id, refresh) =>
    h(
      'button',
      {
        onclick: () => {
          toggle(id);
          rerender();
          refresh();
        },
      },
      ui.selected.has(id) ? 'selected ✓ (click to unselect)' : 'select',
    ),
  );
  return h(
    'fieldset',
    {},
    h('legend', {}, 'Find missed duplicates (time order)'),
    h(
      'p',
      { class: 'muted' },
      'Select photos (the "select" button) that ARE duplicate shots but were not grouped, then "Mark selected as one cluster". When a page is checked, "Mark page reviewed" (unlabelled = unique). Click a photo for the full-size preview. Caption = predicted group id.',
    ),
    h(
      'div',
      { class: 'thumbs' },
      ...idxs.map((i, k) => {
        const id = items[i]?.id ?? '';
        const grouped = (comp[i] ?? i) !== i || comp.some((r, j) => j !== i && r === comp[i]);
        return thumb(i, items, {
          selected: ui.selected.has(id),
          caption: `${grouped ? `g${String(comp[i])}` : ''}${state.labels.reviewed[id] ? ' ✓' : ''}`,
          onopen: open(k),
          after: h(
            'button',
            {
              onclick: () => {
                toggle(id);
                rerender();
              },
            },
            ui.selected.has(id) ? 'unselect' : 'select',
          ),
        });
      }),
    ),
    h(
      'p',
      {},
      h(
        'button',
        {
          onclick: () => {
            ui.browsePage = Math.max(0, ui.browsePage - 1);
            rerender();
          },
        },
        '‹ prev',
      ),
      ` page ${String(ui.browsePage + 1)} / ${String(pages)} `,
      h(
        'button',
        {
          onclick: () => {
            ui.browsePage = Math.min(pages - 1, ui.browsePage + 1);
            rerender();
          },
        },
        'next ›',
      ),
      ' ',
      h(
        'button',
        {
          onclick: () => {
            if (ui.selected.size > 1) markSame(state.labels, [...ui.selected]);
            ui.selected.clear();
            persist(rerender);
          },
        },
        'Mark selected as one cluster',
      ),
      ' ',
      h(
        'button',
        {
          onclick: () => {
            markReviewed(state.labels, pageIds);
            persist(rerender);
          },
        },
        'Mark page reviewed',
      ),
    ),
  );
}

export function renderDups(root: HTMLElement, rerender: () => void): void {
  if (state.items.length === 0) {
    root.replaceChildren(h('p', {}, 'Analyse a folder first (tab 1).'));
    return;
  }
  if (ui.model === '' || (ui.model !== 'none' && !state.emb.has(ui.model))) {
    ui.model = defaultModelKey();
    pairsCache = null;
  }
  const { items, pairs } = dupItems();
  const comp = components(items.length, pairs, ui.setting);
  const groups = groupsOf(comp);
  const s = scoreDups(items, comp, dupTruth(state.labels));
  root.replaceChildren(
    h(
      'p',
      { class: 'instruction' },
      'Duplicate = the SAME SHOT taken again (burst, or a re-shot seconds later with almost the same framing). Photos of the same place or scene with a different framing are NOT duplicates — use "Should split" / "Wrong" (prd 3.4).',
    ),
    controls(rerender),
    h(
      'p',
      {},
      `${String(groups.length)} groups, ${String(groups.reduce((n, g) => n + g.length, 0))} photos grouped · candidate pairs ≤ ${String(MAX_WINDOW)} s: ${String(pairs.length)} · reviewed photos: ${String(Object.keys(state.labels.reviewed).length)}`,
    ),
    table(
      ['precision (pairs)', 'recall (pairs)', 'pure groups / fully reviewed'],
      [[pct(s.precision), pct(s.recall), `${String(s.pureGroups)} / ${String(s.reviewedGroups)}`]],
    ),
    h(
      'details',
      {
        open: ui.gridOpen,
        ontoggle: (e: Event) => {
          const open = (e.target as HTMLDetailsElement).open;
          if (open !== ui.gridOpen) {
            ui.gridOpen = open;
            rerender();
          }
        },
      },
      h(
        'summary',
        {},
        'Threshold grid: P/R for every cosine × dHash at this window (click a cell to apply)',
      ),
      ui.gridOpen ? grid(items, pairs, rerender) : null,
    ),
    h('h3', {}, 'Groups'),
    ...groups.slice(0, ui.shownGroups).map((g) => groupStrip(g, items, rerender)),
    groups.length > ui.shownGroups
      ? h(
          'button',
          {
            onclick: () => {
              ui.shownGroups += 40;
              rerender();
            },
          },
          `Show more (${String(groups.length - ui.shownGroups)} left)`,
        )
      : '',
    labelledClusters(items, rerender),
    browse(items, comp, rerender),
  );
}

/** Existing labelled clusters (largest first), with the same Correct / Should split / Wrong controls. */
function labelledClusters(items: DupItem[], rerender: () => void): HTMLElement {
  const index = new Map(items.map((it, i) => [it.id, i]));
  const byCluster = new Map<string, number[]>();
  for (const [id, c] of Object.entries(state.labels.cluster)) {
    const i = index.get(id);
    if (i === undefined) continue;
    const list = byCluster.get(c);
    if (list) list.push(i);
    else byCluster.set(c, [i]);
  }
  const clusters = [...byCluster.values()]
    .filter((g) => g.length > 1)
    .map((g) => g.sort((a, b) => a - b))
    .sort((a, b) => b.length - a.length);
  const shown = clusters.slice(0, ui.shownClusters);
  return h(
    'details',
    {
      open: ui.clustersOpen,
      ontoggle: (e: Event) => {
        const open = (e.target as HTMLDetailsElement).open;
        if (open !== ui.clustersOpen) {
          ui.clustersOpen = open;
          rerender();
        }
      },
    },
    h(
      'summary',
      {},
      `Your labelled clusters: ${String(clusters.length)} (largest first) — split scene clusters into same-shot groups here`,
    ),
    ...(ui.clustersOpen ? shown.map((g) => groupStrip(g, items, rerender)) : []),
    ui.clustersOpen && clusters.length > shown.length
      ? h(
          'button',
          {
            onclick: () => {
              ui.shownClusters += 20;
              rerender();
            },
          },
          `Show more (${String(clusters.length - shown.length)} left)`,
        )
      : '',
  );
}
