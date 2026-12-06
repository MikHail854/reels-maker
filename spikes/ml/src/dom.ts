/** Tiny DOM helpers (the spike has no UI framework). */

type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, string | number | boolean | ((ev: Event) => void) | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'number' ? String(c) : c);
  }
  return el;
}

/** Wraps an async handler for addEventListener; errors are shown in the status line. */
export function asyncHandler(fn: () => Promise<void>): () => void {
  return () => {
    fn().catch((e: unknown) => {
      console.error(e);
      setStatus(`Ошибка: ${String(e)}`);
    });
  };
}

export function setStatus(text: string): void {
  const el = document.getElementById('status');
  if (el) el.textContent = text;
}

export const pct = (v: number | null): string =>
  v === null || Number.isNaN(v) ? '—' : `${(v * 100).toFixed(0)}%`;
export const ms = (v: number): string => (v >= 100 ? v.toFixed(0) : v.toFixed(1));

export function table(
  head: readonly string[],
  rows: readonly (readonly Child[])[],
): HTMLTableElement {
  return h(
    'table',
    {},
    h('thead', {}, h('tr', {}, ...head.map((c) => h('th', {}, c)))),
    h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((c) => h('td', {}, c))))),
  );
}

export function inputValue(id: string): string {
  const el = document.getElementById(id);
  return el instanceof HTMLInputElement || el instanceof HTMLSelectElement ? el.value : '';
}

export function checked(id: string): boolean {
  const el = document.getElementById(id);
  return el instanceof HTMLInputElement && el.checked;
}

/** "What to do on this tab" box for the product owner: numbered plain-language steps, open by default. */
export function help(
  steps: readonly (Node | string)[],
  title = 'Что делать на этой вкладке',
): HTMLElement {
  return h(
    'details',
    { class: 'help', open: true },
    h('summary', {}, title),
    h('ol', {}, ...steps.map((st) => h('li', {}, st))),
  );
}
