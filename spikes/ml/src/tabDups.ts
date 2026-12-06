/**
 * Tab 3: near-duplicate calibration (prd 3.4). The owner varies window / cosine / dHash, labels groups
 * (correct / split / wrong) and marks missed duplicates; pair-level precision/recall per setting.
 */
import { DUP_COSINES, DUP_HAMMINGS, DUP_WINDOWS_SEC, DUPS } from './config';
import { h, help, pct, table } from './dom';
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
      'Некоторые фото ВНЕ этой группы раньше были отмечены как тот же кадр, что и фото, которые вы сейчас разделяете по разным буквам.\n\n' +
        'OK — сохранить новое разделение (те внешние фото останутся вместе с первой частью).\nОтмена — ничего не менять.',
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
      title: extra.onclick ? 'Клик — сменить букву' : 'Клик — открыть фото на весь экран',
      onclick: extra.onclick ?? extra.onopen,
    }),
    extra.letter !== undefined ? h('span', { class: 'letter' }, extra.letter ?? '–') : null,
    extra.onclick && extra.onopen
      ? h(
          'button',
          { class: 'pv-open', title: 'Открыть фото на весь экран', onclick: extra.onopen },
          '⤢',
        )
      : null,
    h(
      'span',
      { class: 'lbl' },
      extra.caption ?? (prev ? `+${((it.timeMs - prev.timeMs) / 1000).toFixed(0)} с` : ''),
    ),
    extra.after ?? null,
  );
}

function dupCaption(id: string): string {
  const c = state.labels.cluster[id];
  return `${state.labels.reviewed[id] ? 'проверено' : 'не проверено'}${c ? ` · ваша группа ${c}` : ''}`;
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
    h('legend', {}, 'Настройка (для разметки не менять)'),
    h(
      'label',
      {},
      'модель (embedding) ',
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
          'нет (только dHash, prd 3.2.6)',
        ),
      ),
    ),
    h(
      'label',
      {},
      'окно по времени ',
      h(
        'select',
        {
          onchange: (e: Event) => set({ windowSec: Number((e.target as HTMLSelectElement).value) }),
        },
        ...DUP_WINDOWS_SEC.map((w) =>
          h('option', { value: w, selected: w === ui.setting.windowSec }, `${String(w)} с`),
        ),
      ),
    ),
    h(
      'label',
      {},
      `сходство (cos) ≥ ${cosOff ? 'выкл' : (ui.setting.cos ?? 0).toFixed(2)} `,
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
      ' выкл',
    ),
    h(
      'label',
      {},
      `dHash ≤ ${hamOff ? 'выкл' : String(ui.setting.ham)} `,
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
      ' выкл',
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
      h('th', {}, cos === null ? 'cos выкл' : `cos ≥ ${cos.toFixed(2)}`),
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
            title: `групп ${String(s.groups)}, проверено ${String(s.reviewedGroups)}, чистых ${String(s.pureGroups)}, верных пар (TP) ${String(s.tp)}/${String(s.predPairs)}, всего истинных пар ${String(s.truePairs)}`,
            style:
              f1 === null ? '' : `background: hsl(${String(Math.round(f1 * 120))} 60% 50% / 0.35)`,
            onclick: () => {
              ui.setting = { ...ui.setting, cos, ham };
              rerender();
            },
          },
          `P ${pct(s.precision)} R ${pct(s.recall)} · ${String(s.groups)} гр.`,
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
        h('th', {}, `окно ${String(ui.setting.windowSec)} с`),
        ...hamCols.map((x) => h('th', {}, x === null ? 'dHash выкл' : `dHash ≤ ${String(x)}`)),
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
      ? 'размечено: один и тот же кадр'
      : clusters.size === ids.length
        ? 'размечено: повторов нет'
        : 'размечено: разделено на группы'
    : 'не размечено';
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
              title:
                'Сменить букву: уже использованные буквы → новая буква → «–» (уникальное фото)',
              onclick: () => {
                cycle(k);
                rerender();
                refresh();
              },
            },
            `буква: ${splitting.letters[k] ?? '–'} (клик — сменить)`,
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
      h('div', { class: reviewed ? 'ok' : 'muted' }, `${String(g.length)} фото · ${verdict}`),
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
              'Сохранить разделение',
            ),
            h(
              'button',
              {
                onclick: () => {
                  ui.split = null;
                  rerender();
                },
              },
              'Отмена',
            ),
            h(
              'div',
              { class: 'muted' },
              'Клик по фото меняет букву: уже использованные буквы → новая буква → «–». Одинаковая буква = один и тот же кадр. «–» = уникальное фото (ни с чем в группе не повторяется). Открыть фото на весь экран — кнопка ⤢. Затем «Сохранить разделение».',
            ),
          )
        : h(
            'span',
            {},
            h(
              'button',
              {
                title: 'Все фото группы — один и тот же кадр (из них оставили бы одно)',
                onclick: () => {
                  markSame(lab, ids);
                  persist(rerender);
                },
              },
              '✓ Все — один и тот же кадр',
            ),
            ' ',
            h(
              'button',
              {
                title:
                  'В группе несколько разных кадров: пометить буквами, какие фото — один и тот же кадр',
                onclick: () => {
                  ui.split = { ids, letters: ids.map(() => 'A') };
                  rerender();
                },
              },
              '✂ Разделить на группы',
            ),
            ' ',
            h(
              'button',
              {
                title: 'Все фото группы — разные кадры, ни одно не повторяет другое',
                onclick: () => {
                  partition(
                    ids,
                    ids.map(() => null),
                  );
                  persist(rerender);
                },
              },
              '✗ Здесь нет повторов',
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
      ui.selected.has(id) ? 'выбрано ✓ (клик — снять)' : 'выбрать',
    ),
  );
  return h(
    'fieldset',
    {},
    h('legend', {}, 'Найти пропущенные дубликаты (все фото по порядку съёмки)'),
    h(
      'p',
      {},
      'Здесь все фото поездки по времени, по 60 на странице. Ищите повторные кадры, которые программа НЕ собрала в группу. ' +
        'Нашли — нажмите «выбрать» под каждым фото этого кадра, затем «Выбранные — один и тот же кадр». ' +
        'Когда страница просмотрена — «Страница проверена»: все фото страницы, которые вы не отметили как повтор, будут считаться уникальными (без дубликатов).',
    ),
    h(
      'p',
      { class: 'muted' },
      'Клик по фото — на весь экран. Подпись «гр.N» = номер группы, которую предложила программа; «✓» = страница с этим фото уже проверена.',
    ),
    h(
      'div',
      { class: 'thumbs' },
      ...idxs.map((i, k) => {
        const id = items[i]?.id ?? '';
        const grouped = (comp[i] ?? i) !== i || comp.some((r, j) => j !== i && r === comp[i]);
        return thumb(i, items, {
          selected: ui.selected.has(id),
          caption: `${grouped ? `гр.${String(comp[i])}` : ''}${state.labels.reviewed[id] ? ' ✓' : ''}`,
          onopen: open(k),
          after: h(
            'button',
            {
              onclick: () => {
                toggle(id);
                rerender();
              },
            },
            ui.selected.has(id) ? 'снять' : 'выбрать',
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
        '‹ назад',
      ),
      ` страница ${String(ui.browsePage + 1)} / ${String(pages)} `,
      h(
        'button',
        {
          onclick: () => {
            ui.browsePage = Math.min(pages - 1, ui.browsePage + 1);
            rerender();
          },
        },
        'вперёд ›',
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
        'Выбранные — один и тот же кадр',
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
        'Страница проверена',
      ),
    ),
  );
}

/** Plain-language steps for the owner (docs/spikes/ml.md "Calibration procedure", step 4). */
function dupHelp(): HTMLElement {
  return help([
    'Если вы уже размечали дубликаты раньше: сначала на вкладке «5 · Экспорт» нажмите «Сбросить только разметку дубликатов» — прошлая разметка собирала целые сцены, а не повторные кадры.',
    'Прочитайте определение в оранжевой рамке ниже — это самое важное.',
    'Ниже программа показывает группы похожих фото. Откройте фото группы на весь экран (клик по миниатюре; ←/→ — соседние фото группы) и нажмите ОДНУ кнопку под группой: «✓ Все — один и тот же кадр», «✂ Разделить на группы» или «✗ Здесь нет повторов».',
    '«✂ Разделить на группы» — если в группе несколько разных кадров. На каждом фото появится буква. Клик по фото меняет букву. Одинаковая буква = один и тот же кадр; «–» = уникальное фото (ни с чем не повторяется). Потом «Сохранить разделение».',
    'Раздел «Ваши размеченные группы» (свёрнут) — уже отмеченные группы, в том числе из прошлой разметки. Если вы не сбрасывали разметку, проверьте и исправьте их здесь теми же кнопками.',
    'Затем внизу «Найти пропущенные дубликаты»: пролистайте все фото по страницам, отметьте повторные кадры, которые программа не собрала, и на каждой просмотренной странице нажмите «Страница проверена».',
    'Настройки и таблицу «для разработчика» не трогайте. Когда закончите — вкладка «4 · Брак».',
  ]);
}

/** Prominent definition of a duplicate with examples (prd 3.4; docs/spikes/ml.md Finding 2). */
function definition(): HTMLElement {
  return h(
    'div',
    { class: 'definition' },
    h(
      'p',
      {},
      h('b', {}, 'Дубликат = тот же самый кадр, снятый повторно'),
      ' (серия/burst или пересъёмка через несколько секунд почти с тем же кадрированием) — из такой группы оставили бы одно фото.',
    ),
    h(
      'p',
      {},
      h('b', {}, 'НЕ дубликаты:'),
      ' фото того же места или сцены с другим ракурсом, другим зумом, другими людьми в кадре. Это разные кадры, даже если сняты в одну минуту.',
    ),
    h(
      'p',
      {},
      '✓ Дубликаты: 6 кадров серии одного прыжка в воду; два почти одинаковых снимка заката подряд; одно и то же групповое фото, переснятое, потому что кто-то моргнул.',
    ),
    h(
      'p',
      {},
      '✗ Не дубликаты: общий план собора и крупный план его двери; та же компания за столом, снятая с другой стороны; пейзаж без людей и тот же пейзаж с человеком в кадре; горизонтальный и вертикальный снимок одного вида.',
    ),
  );
}

export function renderDups(root: HTMLElement, rerender: () => void): void {
  if (state.items.length === 0) {
    root.replaceChildren(h('p', {}, 'Сначала проанализируйте папку (вкладка «1 · Анализ»).'));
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
    dupHelp(),
    definition(),
    controls(rerender),
    h(
      'p',
      {},
      `Групп: ${String(groups.length)}, фото в группах: ${String(groups.reduce((n, g) => n + g.length, 0))} · проверено вами фото: ${String(Object.keys(state.labels.reviewed).length)}`,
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
        `Точность и полнота (для разработчика): P ${pct(s.precision)} · R ${pct(s.recall)}`,
      ),
      h(
        'p',
        { class: 'muted dev-note' },
        'P (precision) = доля верных срабатываний: какая часть пар, собранных программой, — действительно один и тот же кадр. R (recall) = доля найденных: какую часть настоящих повторов программа собрала. ' +
          `Пар-кандидатов в окне ≤ ${String(MAX_WINDOW)} с: ${String(pairs.length)}. Таблица ниже: P/R для каждой пары порогов cos × dHash при текущем окне (клик по ячейке применяет пороги).`,
      ),
      table(
        ['точность P (пары)', 'полнота R (пары)', 'чистых групп / полностью проверенных'],
        [
          [
            pct(s.precision),
            pct(s.recall),
            `${String(s.pureGroups)} / ${String(s.reviewedGroups)}`,
          ],
        ],
      ),
      ui.gridOpen ? grid(items, pairs, rerender) : null,
    ),
    h('h3', {}, 'Группы похожих фото, которые предлагает программа'),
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
          `Показать ещё (осталось ${String(groups.length - ui.shownGroups)})`,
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
      `Ваши размеченные группы: ${String(clusters.length)} (сначала самые большие) — здесь можно исправить старую разметку`,
    ),
    h(
      'p',
      { class: 'muted' },
      'Это группы, которые вы уже отметили как один и тот же кадр (в том числе в прошлый раз). В прошлой разметке сюда попадали целые сцены — это неверно. ' +
        'Если группа содержит разные кадры — «✂ Разделить на группы»; если повторов нет вообще — «✗ Здесь нет повторов».',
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
          `Показать ещё (осталось ${String(clusters.length - shown.length)})`,
        )
      : '',
  );
}
