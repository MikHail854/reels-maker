/** Tab 4: junk rules (prd 3.3) — flagged items per rule, owner labels, precision/recall per threshold. */
import { BLURRY_SWEEP, DARK_SWEEP, ZS_THRESHOLDS, type ZsLabel } from './config';
import { h, help, pct, table } from './dom';
import { percentile } from './imageMetrics';
import {
  classify,
  JUNK_LABELS,
  LABEL_TITLE_RU,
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
  tablesOpen: false,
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
  `P ${pct(s.precision)} (размечено ${String(s.labelledPredicted)} из ${String(s.predicted)}) · R≈${pct(s.recall)} (пропусков≈${s.fnEst === null ? '?' : s.fnEst.toFixed(1)}, в выборке ${String(s.sampled)})`;

function scoreTables(
  zs: Map<string, Record<ZsLabel, number>> | null,
  rerender: () => void,
): HTMLElement {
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
    'details',
    {
      open: ui.tablesOpen,
      ontoggle: (e: Event) => {
        const open = (e.target as HTMLDetailsElement).open;
        if (open !== ui.tablesOpen) {
          ui.tablesOpen = open;
          rerender();
        }
      },
    },
    h(
      'summary',
      {},
      `Точность и полнота правил (для разработчика) · размечено фото: ${String(t.size)}`,
    ),
    h(
      'p',
      { class: 'muted dev-note' },
      'P (precision) = доля верных срабатываний: сколько из отмеченных правилом фото действительно брак. R (recall) = доля найденного брака: сколько всего брака правило нашло. ' +
        `Размечено: ${String(t.size)} (из них ${String(smp.size)} — из случайных выборок НЕ отмеченных фото). P считается только по размеченным отмеченным фото; R — оценка по выборкам (docs/spikes/ml.md). Параметры, которые не перебираются в таблице, взяты из PRD.`,
    ),
    table(
      ['класс', ...ZS_THRESHOLDS.map((z) => `zero-shot ≥ ${String(z)}`), 'текущие пороги'],
      [...JUNK_LABELS, 'any' as const].map((l) => [
        LABEL_TITLE_RU[l],
        ...byZs.map((s) => cell(s[l])),
        cell(cur[l]),
      ]),
    ),
    table(
      ['правило', ...DARK_SWEEP.map((d) => `экспозиция < ${String(d)}`)],
      [[LABEL_TITLE_RU.dark, ...byDark.map(cell)]],
    ),
    table(
      ['правило', ...BLURRY_SWEEP.map((b) => `резкость (sharpNorm) < ${String(b)}`)],
      [[LABEL_TITLE_RU.blurry, ...byBlur.map(cell)]],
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
            title: `Да, это брак этого типа: ${LABEL_TITLE_RU[flagged]}`,
            onclick: () => setLabel(it.id, flagged, fromSample, rerender),
          },
          '✓ Да, это брак',
        )
      : null,
    h(
      'button',
      {
        title: 'Нормальное фото, не брак — его не надо выбрасывать',
        onclick: () => setLabel(it.id, 'ok', fromSample, rerender),
      },
      flagged ? '✗ Нормальное фото' : 'Нормальное фото',
    ),
    h(
      'select',
      {
        title: 'Это брак, но другого типа — выберите тип (первый пункт снимает метку)',
        onchange: (e: Event) => {
          const v = (e.target as HTMLSelectElement).value;
          setLabel(it.id, v === '' ? null : (v as TrueLabel), fromSample, rerender);
        },
      },
      h('option', { value: '' }, flagged ? 'Другой тип брака…' : 'Это брак, тип…'),
      ...TRUE_LABELS.map((l) => h('option', { value: l, selected: cur === l }, LABEL_TITLE_RU[l])),
    ),
    h(
      'span',
      { class: `lbl ${cur === undefined ? 'muted' : cur === flagged ? 'ok' : 'bad'}` },
      cur === undefined ? 'не размечено' : `метка: ${LABEL_TITLE_RU[cur]}`,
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
      title: 'Клик — открыть фото на весь экран',
      onclick: open,
    }),
    h('span', { class: 'lbl' }, caption),
    labelControls(it, flagged, rerender),
  );
}

function caption(it: ItemRecord, zs: Record<ZsLabel, number> | undefined): string {
  const z = zs
    ? `скр ${zs.screenshot.toFixed(2)} док ${zs.document.toFixed(2)} случ ${zs.accidental.toFixed(2)} · `
    : '';
  return `${z}яркость ${it.exposure.toFixed(2)} цвет ${it.colorfulness.toFixed(2)}`;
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
      'Эстетика: для этой модели нет оценщика (см. docs/spikes/ml.md).',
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
    h('summary', {}, `Проверка эстетики (для разработчика, ${head.id}): 12 лучших / 12 худших`),
    strip(scored.slice(0, 12)),
    strip(scored.slice(-12)),
  );
}

/** Plain-language steps for the owner (docs/spikes/ml.md "Calibration procedure", step 5). */
function junkHelp(): HTMLElement {
  return help([
    'Брак = фото, которое точно не нужно ни в посты, ни в архив лучших: скриншот, фото документа или текста, случайный кадр (карман, палец, пол), слишком тёмное, размытое.',
    'Настройки наверху не меняйте: страница открыта с самыми мягкими порогами, поэтому одна разметка подходит для всех вариантов порогов.',
    'Ниже — разделы по типам брака. В каждом — фото, которые программа посчитала браком этого типа.',
    'Открывайте каждое фото на весь экран — клик по миниатюре. Размытость оценивайте только при 100 % (кнопка «100%» в просмотре): по маленькой миниатюре её не видно. ←/→ — соседние фото, Esc — закрыть. Кнопки разметки есть и внизу просмотра.',
    'Для каждого фото: «✓ Да, это брак» — программа права, это брак именно этого типа; «✗ Нормальное фото» — фото хорошее, выбрасывать не надо; меню «Другой тип брака…» — это брак, но другого типа (например, не размытое, а слишком тёмное).',
    'Фото в разделе показаны в случайном порядке, поэтому не обязательно размечать все: достаточно 30–60 в каждом разделе. «Показать ещё 60» добавляет фото.',
    'Затем внизу — «Случайная выборка…»: найдите брак, который программа пропустила, и нажмите «Ещё выборка». Сделайте 2–3 выборки.',
    'Когда закончите — вкладка «5 · Экспорт».',
  ]);
}

export function renderJunk(root: HTMLElement, rerender: () => void): void {
  if (state.items.length === 0) {
    root.replaceChildren(h('p', {}, 'Сначала проанализируйте папку (вкладка «1 · Анализ»).'));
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
    junkHelp(),
    h(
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
              rerender();
            },
          },
          ...modelKeys().map((k) =>
            h('option', { value: k, selected: k === ui.model }, modelLabel(k)),
          ),
          h(
            'option',
            { value: 'none', selected: ui.model === 'none' },
            'нет (без zero-shot, prd 3.2.6)',
          ),
        ),
      ),
      h(
        'label',
        {},
        'усреднение подсказок (ensemble) ',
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
            'центроид класса (среднее подсказок)',
          ),
          h(
            'option',
            { value: 'sum-prompts', selected: ui.mode === 'sum-prompts' },
            'softmax по подсказкам, сумма по классу',
          ),
        ),
      ),
      h('span', {}, 'пороги для разметки (по умолчанию самые мягкие): '),
      sel('zero-shot ≥', ZS_THRESHOLDS, ui.zs, (v) => (ui.zs = v)),
      sel('тёмное: экспозиция <', DARK_SWEEP, ui.dark, (v) => (ui.dark = v)),
      sel('размытое: резкость (sharpNorm) <', BLURRY_SWEEP, ui.blurry, (v) => (ui.blurry = v)),
    ),
    scoreTables(zs, rerender),
    ...JUNK_LABELS.map((l) => {
      const items = state.items.filter((it) => pred.get(it.id) === l);
      const labelled = items.filter((it) => state.labels.junk[it.id] !== undefined).length;
      // Seeded shuffle, not first-N-by-time: a partial review is then a random sample of the flagged set.
      const shown = seededShuffle(items, 1000 + JUNK_LABELS.indexOf(l)).slice(0, ui.shownPerRule);
      return h(
        'details',
        { open: items.length > 0 },
        h(
          'summary',
          {},
          `${LABEL_TITLE_RU[l]}: программа отметила ${String(items.length)}, вы разметили ${String(labelled)}`,
        ),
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
              'Показать ещё 60',
            )
          : '',
      );
    }),
    h(
      'details',
      { open: true },
      h(
        'summary',
        {},
        'Случайная выборка фото, которые программа НЕ отметила (найти пропущенный брак)',
      ),
      h(
        'p',
        { class: 'muted' },
        'Зачем: чтобы понять, сколько брака программа пропускает. Здесь 60 случайных фото, которые правила посчитали нормальными. ' +
          'Если среди них есть брак — откройте фото и выберите тип брака в меню «Это брак, тип…». Нормальные можно не трогать.',
      ),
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
          'Остальные в этой выборке — нормальные',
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
          'Ещё выборка',
        ),
        h(
          'span',
          { class: 'muted' },
          ' Внимание: «Ещё выборка» сначала отмечает все ещё не размеченные фото этой выборки как нормальные, и только потом показывает новые. Поэтому сначала отметьте брак в текущей выборке.',
        ),
      ),
    ),
    aestheticSection(),
  );
}
