/**
 * The screen error boundary (T21 review): a screen that fails to render or whose lazy chunk fails
 * to load shows the §4 `E_INTERNAL` blocking banner (not a blank root). «Начать заново» resets the
 * store after a render error and reloads the page after a chunk failure (React.lazy caches it).
 *
 * Not covered here: a failing Review prefetch in Processing staying silent — making a real
 * `import('./Review')` fail needs a broken build; the prefetch only swallows its rejection.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App, type ScreenComponents } from '../src/App';
import { lazyScreen } from '../src/app/lazyScreen';
import { appStore } from '../src/app/store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ok = (id: string) => () => createElement('p', { 'data-testid': id });
const BrokenChunk = lazyScreen(() =>
  Promise.reject(new TypeError('Failed to fetch dynamically imported module')),
);
const Throws = (): never => {
  throw new Error('render failed');
};

const SCREENS: ScreenComponents = {
  unsupported: ok('screen-unsupported'),
  pick: ok('screen-pick'),
  processing: ok('screen-processing'),
  review: ok('screen-review'),
  excluded: Throws,
  export: ok('screen-export'),
  about: BrokenChunk,
};

let root: Root | null = null;
let host: HTMLElement | null = null;

async function mount(reload: () => void = () => undefined): Promise<HTMLElement> {
  host = document.createElement('div');
  document.body.append(host);
  const r = createRoot(host, { onCaughtError: () => undefined });
  root = r;
  await act(async () => {
    r.render(createElement(App, { screens: SCREENS, reload }));
    await Promise.resolve();
  });
  return host;
}

async function open(screen: 'about' | 'excluded', el: HTMLElement): Promise<HTMLElement> {
  // `excluded` needs a session: put a minimal one in place (the screen itself is replaced).
  if (screen === 'excluded') appStore.setState({ session: {} as never });
  await act(async () => {
    appStore.getState().go(screen);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await vi.waitFor(() => {
    expect(el.querySelector('[data-testid="error-blocking"]')).not.toBeNull();
  });
  return el.querySelector<HTMLElement>('[data-testid="error-blocking"]') as HTMLElement;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  appStore.getState().reset();
  vi.restoreAllMocks();
});

describe('App screen boundary', () => {
  it('shows the E_INTERNAL banner instead of a blank page when a screen chunk fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const el = await mount();

    const banner = await open('about', el);

    expect(banner.getAttribute('data-code')).toBe('E_INTERNAL');
    expect(el.querySelector('[data-testid="error-id"]')).not.toBeNull();
  });

  it('reloads the page when «Начать заново» is pressed after a chunk failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const reload = vi.fn();
    const el = await mount(reload);
    const banner = await open('about', el);

    await act(async () => {
      banner.querySelector<HTMLButtonElement>('[data-testid="restart"]')?.click();
      await Promise.resolve();
    });

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('recovers to the pick screen when «Начать заново» is pressed after a render error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const reload = vi.fn();
    const el = await mount(reload);
    const banner = await open('excluded', el);

    await act(async () => {
      banner.querySelector<HTMLButtonElement>('[data-testid="restart"]')?.click();
      await Promise.resolve();
    });

    expect(reload).not.toHaveBeenCalled();
    expect(el.querySelector('[data-testid="error-blocking"]')).toBeNull();
    expect(el.querySelector('[data-testid="screen-pick"]')).not.toBeNull();
  });
});
