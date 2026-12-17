import { describe, expect, it } from 'vitest';

import {
  centredOffset,
  clampView,
  FIT_VIEW,
  fitBox,
  maxZoom,
  pixelBox,
  screenDecodeSize,
  swipeStep,
  zoomAt,
} from './zoom';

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

describe('pixelBox', () => {
  it('rounds a fractional size to whole device pixels', () => {
    expect(pixelBox({ width: 708.75, height: 945 }, null, 1)).toEqual({ width: 709, height: 945 });
    expect(pixelBox({ width: 675, height: 900 }, null, 1.5).width * 1.5).toBeCloseTo(1013, 6);
  });

  it('takes the size of the bitmap when it differs only by rounding', () => {
    const box = pixelBox({ width: 708.75, height: 945 }, { width: 708, height: 945 }, 1);

    expect(box).toEqual({ width: 708, height: 945 });
  });

  it('takes the size of the bitmap when the browser rounded the derived side up', () => {
    const box = pixelBox({ width: 457.5, height: 610 }, { width: 573, height: 763 }, 1.25);

    expect(box.width * 1.25).toBeCloseTo(573, 6);
    expect(box.height * 1.25).toBeCloseTo(763, 6);
  });

  it('ignores a bitmap decoded for another size', () => {
    const box = pixelBox({ width: 708.75, height: 945 }, { width: 300, height: 400 }, 1);

    expect(box).toEqual({ width: 709, height: 945 });
  });
});

describe('centredOffset', () => {
  it('centres on a whole device pixel', () => {
    expect(centredOffset(1905, 709, 1)).toBe(598);
    expect(centredOffset(1440, 675.2, 1.25) * 1.25).toBeCloseTo(478, 6);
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
