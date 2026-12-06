import { describe, expect, it } from 'vitest';

import { clampView, FIT_VIEW, fitBox, maxZoom, screenDecodeSize, swipeStep, zoomAt } from './zoom';

const STAGE = { width: 400, height: 800 };

describe('fitBox', () => {
  it('contains a landscape photo in a portrait stage', () => {
    const box = fitBox(4000, 3000, STAGE);

    expect(box).toEqual({ width: 400, height: 300 });
  });

  it('does not enlarge a photo smaller than the stage', () => {
    expect(fitBox(200, 100, STAGE)).toEqual({ width: 200, height: 100 });
  });
});

describe('maxZoom', () => {
  it('allows zoom up to one source pixel per device pixel', () => {
    // prd 3.11.5: zoom up to 100 % pixels
    const max = maxZoom(4000, { width: 400, height: 300 }, 2);

    expect(max).toBe(5);
  });

  it('is 1 when the fitted photo already shows every pixel', () => {
    expect(maxZoom(200, { width: 200, height: 100 }, 1)).toBe(1);
  });
});

describe('zoomAt', () => {
  const fitted = { width: 400, height: 300 };

  it('keeps the zoom point still when zooming in', () => {
    const view = zoomAt(FIT_VIEW, 2, 100, 0, fitted, STAGE, 5);

    expect(view).toEqual({ scale: 2, x: -100, y: 0 });
  });

  it('clamps the scale to the maximum', () => {
    const view = zoomAt(FIT_VIEW, 100, 0, 0, fitted, STAGE, 5);

    expect(view.scale).toBe(5);
  });

  it('returns the fitted view when zooming out below 1', () => {
    const view = zoomAt({ scale: 2, x: 50, y: 0 }, 0.1, 0, 0, fitted, STAGE, 5);

    expect(view).toBe(FIT_VIEW);
  });
});

describe('clampView', () => {
  it('limits the pan to the zoomed image bounds', () => {
    const view = clampView({ scale: 2, x: 1000, y: 1000 }, { width: 400, height: 300 }, STAGE, 5);

    expect(view).toEqual({ scale: 2, x: 200, y: 0 });
  });
});

describe('swipeStep', () => {
  it('goes to the next photo when swiped left', () => {
    // prd 3.11.5: swipe to neighbours
    expect(swipeStep(-80, 10)).toBe(1);
  });

  it('goes to the previous photo when swiped right', () => {
    expect(swipeStep(80, 10)).toBe(-1);
  });

  it('ignores short or vertical moves', () => {
    expect([swipeStep(20, 0), swipeStep(60, 90)]).toEqual([0, 0]);
  });
});

describe('screenDecodeSize', () => {
  it('decodes at the fitted size in device pixels', () => {
    // prd 3.11.5: decoded to the screen size, not 512 px
    const size = screenDecodeSize(4000, 3000, STAGE, 2);

    expect(size).toEqual({ widthPx: 800, heightPx: 600 });
  });

  it('never asks for more than the source', () => {
    expect(screenDecodeSize(300, 200, STAGE, 3)).toEqual({ widthPx: 300, heightPx: 200 });
  });
});
