import { describe, expect, it } from 'vitest';

import { sCurveConstants, wbSrgbScale } from '../src/gl/colorParams';

const srgbToLinear = (v: number): number =>
  v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
const linearToSrgb = (v: number): number =>
  v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;

/** The shader's whiteBalance (color.glsl) for one channel. */
const shaderWb = (x: number, gain: number): number =>
  x <= 0.04045 ? x * gain : (x + 0.055) * wbSrgbScale(gain) - 0.055;

describe('wbSrgbScale', () => {
  it('matches sRGB → linear · gain → sRGB within 0.06 LSB for every 8-bit level when the gain is in the prd clamp', () => {
    // prd 3.20.6: WB gains in linear light; prd 3.20.3: gains clamped to [0.85, 1.15]
    let maxErrorLsb = 0;
    for (let gain = 0.85; gain <= 1.15 + 1e-9; gain += 0.01) {
      for (let k = 0; k <= 255; k++) {
        const x = k / 255;
        const exact = linearToSrgb(srgbToLinear(x) * gain);
        maxErrorLsb = Math.max(maxErrorLsb, Math.abs(shaderWb(x, gain) - exact) * 255);
      }
    }

    expect(maxErrorLsb).toBeLessThan(0.06);
  });

  it('is exactly 1 when the gain is 1', () => {
    expect(wbSrgbScale(1)).toBe(1);
  });
});

describe('sCurveConstants', () => {
  it.each([0.3, 0.5, 0.62])(
    'normalizes the logistic so 0 → 0 and 1 → 1 when the pivot is %s',
    (pivot) => {
      // prd 3.20.6: S = logistic of slope 6 centred at pivot, normalized 0 → 0, 1 → 1
      const { low, scale } = sCurveConstants(pivot);
      const s = (x: number): number => (1 / (1 + Math.exp(-6 * (x - pivot))) - low) * scale;

      expect(s(0)).toBeCloseTo(0, 12);
      expect(s(1)).toBeCloseTo(1, 12);
    },
  );
});
