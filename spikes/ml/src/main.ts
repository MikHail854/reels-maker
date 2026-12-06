/** T3 spike page: ML quality and speed + duplicate/junk calibration UI. Throwaway (Phase 0). */
import { poolSize } from './config';
import { asyncHandler, h, setStatus } from './dom';
import { embeddingModels, isAvailable, loadHead, loadPrompts } from './manifest';
import { state } from './state';
import { renderAnalyze } from './tabAnalyze';
import { renderDups } from './tabDups';
import { renderExport } from './tabExport';
import { renderJunk } from './tabJunk';
import { renderSpeed, runSpeed, type SpeedOptions } from './tabSpeed';
import type { Ep } from './embed.worker';

const TABS = {
  analyze: { title: '1 · Анализ', render: renderAnalyze },
  speed: { title: '2 · Скорость (для разработчика)', render: renderSpeed },
  dups: { title: '3 · Дубликаты', render: renderDups },
  junk: { title: '4 · Брак', render: renderJunk },
  export: { title: '5 · Экспорт', render: renderExport },
} as const;
type TabId = keyof typeof TABS;
let current: TabId = 'analyze';

function render(): void {
  const app = document.getElementById('app');
  if (!app) return;
  const panel = h('main');
  app.replaceChildren(
    h('h1', {}, 'Спайк T3 — качество и скорость ML'),
    h(
      'nav',
      {},
      ...Object.entries(TABS).map(([id, t]) =>
        h(
          'button',
          {
            'aria-current': id === current ? 'page' : undefined,
            onclick: () => {
              current = id as TabId;
              render();
            },
          },
          t.title,
        ),
      ),
    ),
    h(
      'div',
      { id: 'status', role: 'status' },
      document.getElementById('status')?.textContent ?? '',
    ),
    panel,
  );
  TABS[current].render(panel, render);
}

async function init(): Promise<void> {
  const models = embeddingModels();
  for (const m of models) {
    const available: Record<string, boolean> = {};
    for (const [v, f] of Object.entries(m.vision)) available[v] = await isAvailable(f.path);
    state.models.push({ ...m, available });
    const ps = await loadPrompts(m.id).catch((e: unknown) => {
      state.warnings.push(`prompts ${m.id}: ${String(e)}`);
      return null;
    });
    if (ps) state.prompts.set(m.id, ps);
    if (m.aestheticHead && !state.heads.has(m.aestheticHead)) {
      const head = await loadHead(m.aestheticHead);
      if (head) state.heads.set(head.id, head);
    }
  }
}

/** `?autobench=1&n=40&eps=wasm,webgpu&threads=1,4&variants=quantized&faces=1&verify=1` — used by scripts/bench.ts. */
async function autobench(params: URLSearchParams): Promise<void> {
  const variants = (params.get('variants') ?? 'quantized').split(',');
  const only = params.get('models')?.split(',');
  const opts: SpeedOptions = {
    n: Number(params.get('n') ?? 40),
    source: 'synthetic',
    models: state.models.flatMap((m) =>
      only && !only.includes(m.id)
        ? []
        : variants.filter((v) => m.available[v]).map((v) => `${m.id}:${v}`),
    ),
    eps: (params.get('eps') ?? 'wasm').split(',') as Ep[],
    threads: (params.get('threads') ?? `1,${String(poolSize())}`).split(',').map(Number),
    batch: Number(params.get('batch') ?? 1),
    faces: params.get('faces') !== '0',
    verify:
      params.get('verify') === '0'
        ? []
        : (params.get('verifyVariants') ?? 'quantized,fp16').split(','),
    verifyEps: (params.get('verifyEps') ?? 'wasm').split(',') as Ep[],
  };
  await runSpeed(opts);
  (window as Window & { __SPIKE_BENCH__?: unknown }).__SPIKE_BENCH__ = state.bench;
  current = 'speed';
  render();
  document.title = 'BENCH DONE';
}

asyncHandler(async () => {
  render();
  setStatus('Загружаю список моделей…');
  await init();
  setStatus(
    `Готово к работе. Моделей-кандидатов: ${String(state.models.length)} · crossOriginIsolated=${String(self.crossOriginIsolated)}`,
  );
  render();
  const params = new URLSearchParams(location.search);
  if (params.get('autobench')) await autobench(params);
})();
