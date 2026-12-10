/**
 * Lazy slide canvas (prd 3.22.13.1): the `bitmaprenderer` canvas takes the bitmap's own size, so a
 * tile never shows the slide stretched onto the default 300×150 canvas.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type BitmapLoader, useLazyCanvas } from '../src/review/useLazyCanvas';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  host?.remove();
  root = null;
  host = null;
});

function Probe({ load }: { load: BitmapLoader }) {
  const { ref, state } = useLazyCanvas(load);
  return createElement('canvas', { ref, 'data-testid': 'probe', 'data-state': state });
}

describe('useLazyCanvas', () => {
  it('sizes the canvas to the bitmap before showing it', async () => {
    const load: BitmapLoader = () => createImageBitmap(new ImageData(80, 100));
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => {
      root?.render(createElement(Probe, { load }));
    });
    const canvas = host.querySelector('canvas');

    await vi.waitFor(() => {
      expect(canvas?.dataset.state).toBe('ready');
    });

    expect([canvas?.width, canvas?.height]).toEqual([80, 100]);
  });
});
