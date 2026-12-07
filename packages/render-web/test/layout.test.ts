import { describe, expect, it } from 'vitest';

import { BLUR_MAX_RADIUS_TAPS } from '../src/constants';
import { blurPlan, centeredWindow, fitForegroundRect, nestRect } from '../src/gl/layout';

describe('blurPlan', () => {
  it('uses σ = 40 px at 1080 width and blurs at quarter resolution when rendering the export size', () => {
    // prd 3.8.5: σ = 40 px at 1080 width
    const plan = blurPlan(1080, 1350);

    // 40 px at 1080 → 10 px at 270
    expect(plan).toEqual({ widthPx: 270, heightPx: 338, sigmaPx: expect.closeTo(10, 6) as number });
  });

  it('keeps the blur kernel within the shader cap when rendering the 2160 px maximum export', () => {
    // prd 3.17.1 / 3.8.5: σ = 40 · 2160 / 1080 = 80 px → reduced to 10 px at 270 px width
    const plan = blurPlan(2160, 2700);

    expect(plan).toEqual({ widthPx: 270, heightPx: 338, sigmaPx: expect.closeTo(10, 6) as number });
    expect(Math.ceil(3 * plan.sigmaPx)).toBeLessThanOrEqual(BLUR_MAX_RADIUS_TAPS);
  });

  it('keeps full resolution when σ equals the reduced target exactly', () => {
    // prd 3.8.5: 270 px output → σ = 40 · 270 / 1080 = 10 px, so the scale is exactly 1
    const plan = blurPlan(270, 338);

    expect(plan).toEqual({ widthPx: 270, heightPx: 338, sigmaPx: 10 });
  });

  it('scales σ with the output width and keeps full resolution when σ is below the target', () => {
    // prd 3.8.5: σ scales with output width (216 px → 8 px)
    const plan = blurPlan(216, 270);

    expect(plan).toEqual({ widthPx: 216, heightPx: 270, sigmaPx: 8 });
  });
});

describe('centeredWindow', () => {
  it('cuts the width when the frame is wider than the window', () => {
    const r = centeredWindow(2, 0.8);

    expect(r.x).toBeCloseTo(0.3, 9);
    expect(r.w).toBeCloseTo(0.4, 9);
    expect([r.y, r.h]).toEqual([0, 1]);
  });

  it('cuts the height when the frame is taller than the window', () => {
    const r = centeredWindow(0.5, 0.8);

    expect(r.y).toBeCloseTo(0.1875, 9);
    expect(r.h).toBeCloseTo(0.625, 9);
    expect([r.x, r.w]).toEqual([0, 1]);
  });
});

describe('fitForegroundRect', () => {
  it('scales a wide image to the output width and centers it vertically when a ≥ 4:5', () => {
    // prd 3.8.5: fit = whole image scaled to the output width, centered
    const r = fitForegroundRect(2, 0.8);

    expect([r.x, r.w]).toEqual([0, 1]);
    expect(r.h).toBeCloseTo(0.4, 9);
    expect(r.y).toBeCloseTo(0.3, 9);
  });

  it('scales the image to the output height when the image is taller than the output', () => {
    const r = fitForegroundRect(0.5, 0.8);

    expect([r.y, r.h]).toEqual([0, 1]);
    expect(r.w).toBeCloseTo(0.625, 9);
    expect(r.x).toBeCloseTo(0.1875, 9);
  });
});

describe('nestRect', () => {
  it('maps a rect into the outer coordinates when it is normalized to an outer rect', () => {
    const r = nestRect({ x: 0.2, y: 0.1, w: 0.5, h: 0.8 }, { x: 0.5, y: 0.5, w: 0.5, h: 0.5 });

    expect(r.x).toBeCloseTo(0.45, 9);
    expect(r.y).toBeCloseTo(0.5, 9);
    expect(r.w).toBeCloseTo(0.25, 9);
    expect(r.h).toBeCloseTo(0.4, 9);
  });
});
