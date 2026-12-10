import { describe, expect, it } from 'vitest';

import { popoverPosition } from './overlay';

const VIEWPORT = { width: 400, height: 800 };
const PANEL = { width: 200, height: 300 };

describe('popoverPosition', () => {
  it('places the panel 8 px below the anchor, left-aligned, when it fits', () => {
    const anchor = { top: 10, bottom: 50, left: 20, right: 120 };

    expect(popoverPosition(anchor, PANEL, VIEWPORT, 'start')).toEqual({ top: 58, left: 20 });
  });

  it('aligns the right edges when align is end', () => {
    const anchor = { top: 10, bottom: 50, left: 280, right: 380 };

    expect(popoverPosition(anchor, PANEL, VIEWPORT, 'end').left).toBe(180);
  });

  it('keeps the panel 8 px inside the viewport when the anchor is near the right edge', () => {
    const anchor = { top: 10, bottom: 50, left: 350, right: 390 };

    expect(popoverPosition(anchor, PANEL, VIEWPORT, 'start').left).toBe(192);
  });

  it('flips above the anchor when there is no room below', () => {
    const anchor = { top: 700, bottom: 740, left: 20, right: 120 };

    expect(popoverPosition(anchor, PANEL, VIEWPORT, 'start').top).toBe(392);
  });

  it('pins the panel 8 px above the viewport bottom when it fits on neither side', () => {
    const anchor = { top: 200, bottom: 240, left: 20, right: 120 };
    const tall = { width: 200, height: 600 };

    expect(popoverPosition(anchor, tall, VIEWPORT, 'start').top).toBe(192);
  });

  it('keeps the top edge 8 px inside when the panel is taller than the viewport', () => {
    const anchor = { top: 200, bottom: 240, left: 20, right: 120 };
    const huge = { width: 200, height: 900 };

    expect(popoverPosition(anchor, huge, VIEWPORT, 'start').top).toBe(8);
  });
});
