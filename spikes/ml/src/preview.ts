/**
 * Full-screen photo preview for labelling (Duplicates / Junk tabs): the ORIGINAL file decoded in
 * preview.worker.ts (HEIC via libheif, EXIF orientation applied once), fit to the screen, wheel /
 * pinch / double-click zoom up to 100 % (1 image pixel = 1 device pixel) and beyond, drag to pan,
 * ←/→ = neighbours in the same list, Esc closes. The caller supplies the label buttons.
 * Lives on document.body (outside #app) so tab re-renders after a label click do not close it.
 * Resources: one bitmap at a time, owned by the canvas (bitmaprenderer) and released on navigate /
 * close; late decodes are closed; the worker is terminated on close.
 */
import * as Comlink from 'comlink';
import { h } from './dom';
import type { PreviewApi, PreviewDecode } from './preview.worker';
import { state, thumbUrl } from './state';
import type { ItemRecord } from './types';

export type PreviewOptions = {
  /** Item ids of the list the thumbnail belongs to (←/→ walk it). */
  readonly ids: readonly string[];
  readonly index: number;
  /** Label controls for the shown item; re-created after every action via `refresh`. */
  readonly actions?: (id: string, refresh: () => void) => HTMLElement | null;
  readonly caption?: (id: string) => string;
};

const MAX_ZOOM_OVER_100 = 4;

type View = { s: number; x: number; y: number; fit: number; w: number; h: number };

let current: { close: () => void } | null = null;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Opens the overlay (closing a previous one). */
export function openPreview(opts: PreviewOptions): void {
  current?.close();
  const byId = new Map(state.items.map((it) => [it.id, it]));
  let index = clamp(opts.index, 0, Math.max(0, opts.ids.length - 1));
  let token = 0;
  let worker: Worker | null = null;
  let api: Comlink.Remote<PreviewApi> | null = null;
  const view: View = { s: 1, x: 0, y: 0, fit: 1, w: 1, h: 1 };

  const canvas = h('canvas', { class: 'pv-canvas' });
  const ctx = canvas.getContext('bitmaprenderer');
  const fallback = h('img', { class: 'pv-canvas', alt: '' });
  const info = h('span', { class: 'pv-info' });
  const actionsBox = h('span', { class: 'pv-actions' });
  const stage = h('div', { class: 'pv-stage' }, canvas, fallback);
  const closeBtn = h('button', { title: 'Закрыть (Esc)', onclick: () => close() }, 'Закрыть');
  const prevBtn = h('button', { title: 'Предыдущее фото (←)', onclick: () => go(-1) }, '‹');
  const nextBtn = h('button', { title: 'Следующее фото (→)', onclick: () => go(1) }, '›');
  const fitBtn = h(
    'button',
    {
      title: 'Вписать в экран (двойной клик переключает)',
      onclick: () => zoomTo(view.fit),
    },
    'Целиком',
  );
  const oneBtn = h(
    'button',
    {
      title: '100 %: один пиксель фото = один пиксель экрана (так видна размытость)',
      onclick: () => zoomTo(1 / devicePixelRatio),
    },
    '100%',
  );
  const bar = h(
    'div',
    { class: 'pv-bar' },
    prevBtn,
    nextBtn,
    fitBtn,
    oneBtn,
    info,
    actionsBox,
    closeBtn,
  );
  const root = h('div', { class: 'pv-overlay', role: 'dialog', 'aria-modal': 'true' }, stage, bar);

  function apply(): void {
    const t = `translate(${String(view.x)}px, ${String(view.y)}px) scale(${String(view.s)})`;
    canvas.style.transform = t;
    fallback.style.transform = t;
    const pct = Math.round(view.s * devicePixelRatio * 100);
    info.dataset['zoom'] = `${String(pct)}%`;
    renderInfo();
  }

  function zoomAt(next: number, cx: number, cy: number): void {
    const s = clamp(
      next,
      Math.min(view.fit, 1 / devicePixelRatio),
      MAX_ZOOM_OVER_100 / devicePixelRatio,
    );
    view.x = cx - ((cx - view.x) * s) / view.s;
    view.y = cy - ((cy - view.y) * s) / view.s;
    view.s = s;
    apply();
  }

  function zoomTo(s: number): void {
    zoomAt(s, stage.clientWidth / 2, stage.clientHeight / 2);
    if (s === view.fit) center();
  }

  function center(): void {
    view.x = (stage.clientWidth - view.w * view.s) / 2;
    view.y = (stage.clientHeight - view.h * view.s) / 2;
    apply();
  }

  function layout(w: number, hgt: number): void {
    view.w = w;
    view.h = hgt;
    view.fit = Math.min(stage.clientWidth / w, stage.clientHeight / hgt);
    view.s = view.fit;
    center();
  }

  let meta = '';
  function renderInfo(): void {
    const id = opts.ids[index] ?? '';
    const cap = opts.caption?.(id) ?? '';
    info.textContent = `${String(index + 1)} / ${String(opts.ids.length)} · ${info.dataset['zoom'] ?? ''} ${meta} ${cap}`;
  }

  function refreshActions(): void {
    const id = opts.ids[index];
    actionsBox.replaceChildren(
      ...(id && opts.actions ? [opts.actions(id, refreshActions)] : []).filter(
        (x): x is HTMLElement => x !== null,
      ),
    );
  }

  function release(): void {
    ctx?.transferFromImageBitmap(null); // drops the canvas-owned bitmap
  }

  function showFallback(it: ItemRecord, why: string): void {
    fallback.src = thumbUrl(it); // managed by state.revokeThumbs
    fallback.style.display = '';
    canvas.style.display = 'none';
    meta = `(только миниатюра tier-1: ${why})`;
    fallback.onload = () => layout(fallback.naturalWidth, fallback.naturalHeight);
  }

  async function load(): Promise<void> {
    const my = ++token;
    release();
    refreshActions();
    const id = opts.ids[index] ?? '';
    const it = byId.get(id);
    const file = state.files.get(id);
    meta = 'открываю оригинал…';
    renderInfo();
    if (!it) return;
    if (!file) {
      showFallback(it, 'оригинал не выбран в этой сессии');
      return;
    }
    if (!worker) {
      worker = new Worker(new URL('./preview.worker.ts', import.meta.url), { type: 'module' });
      api = Comlink.wrap<PreviewApi>(worker);
    }
    let r: PreviewDecode;
    try {
      r = await (api as Comlink.Remote<PreviewApi>).decode(file, it.ext, it.widthPx, it.heightPx);
    } catch (e) {
      if (my === token) showFallback(it, `E_DECODE_FAILED ${String(e).slice(0, 80)}`);
      return;
    }
    if (my !== token || !ctx) {
      r.bitmap.close(); // stale (navigated/closed meanwhile)
      return;
    }
    const { width, height } = r.bitmap;
    canvas.width = width;
    canvas.height = height;
    ctx.transferFromImageBitmap(r.bitmap); // canvas takes ownership
    canvas.style.display = '';
    fallback.style.display = 'none';
    fallback.removeAttribute('src');
    const scaled =
      width < r.widthPx ? ` (уменьшено с ${String(r.widthPx)}×${String(r.heightPx)})` : '';
    meta = `${String(width)}×${String(height)}${scaled} · ${it.ext} ${r.path} ${String(Math.round(r.decodeMs))} мс`;
    layout(width, height);
  }

  function go(delta: number): void {
    const next = index + delta;
    if (next < 0 || next >= opts.ids.length) return;
    index = next;
    void load();
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowLeft') go(-1);
    else if (e.key === 'ArrowRight') go(1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  // Pointer: drag to pan; two pointers = pinch zoom.
  const pointers = new Map<number, { x: number; y: number }>();
  let pinch = 0;
  stage.addEventListener('pointerdown', (e) => {
    stage.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  });
  stage.addEventListener('pointermove', (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    if (pointers.size === 1) {
      view.x += e.clientX - p.x;
      view.y += e.clientY - p.y;
      p.x = e.clientX;
      p.y = e.clientY;
      apply();
      return;
    }
    p.x = e.clientX;
    p.y = e.clientY;
    const [a, b] = [...pointers.values()];
    if (!a || !b) return;
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinch > 0) zoomAt((view.s * d) / pinch, (a.x + b.x) / 2, (a.y + b.y) / 2);
    pinch = d;
  });
  const up = (e: PointerEvent): void => {
    pointers.delete(e.pointerId);
    pinch = 0;
  };
  stage.addEventListener('pointerup', up);
  stage.addEventListener('pointercancel', up);
  stage.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault(); // trackpad pinch arrives as wheel + ctrlKey
      zoomAt(view.s * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX, e.clientY);
    },
    { passive: false },
  );
  stage.addEventListener('dblclick', (e) => {
    const one = 1 / devicePixelRatio;
    zoomAt(
      Math.abs(view.s - view.fit) < 1e-6 ? Math.max(one, view.fit * 2) : view.fit,
      e.clientX,
      e.clientY,
    );
    if (Math.abs(view.s - view.fit) < 1e-6) center();
  });

  function close(): void {
    token++;
    release();
    worker?.terminate();
    worker = null;
    window.removeEventListener('keydown', onKey, true);
    root.remove();
    current = null;
  }

  window.addEventListener('keydown', onKey, true);
  document.body.append(root);
  current = { close };
  void load();
}
