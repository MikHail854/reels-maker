/** Logistic slope of the contrast S-curve (prd 3.20.6; `CONTRAST_SLOPE` in color.glsl). */
export const CONTRAST_SLOPE = 6; // prd 3.20.6

/** sRGB transfer exponent (IEC 61966-2-1). */
const SRGB_GAMMA = 2.4;

/**
 * Factor that applies a linear-light WB `gain` to an sRGB-encoded value on the power segment of
 * the transfer curve: `srgb(lin(x) · gain) = (x + 0.055) · gain^(1/2.4) − 0.055` (prd 3.20.6).
 */
export function wbSrgbScale(gain: number): number {
  return gain ** (1 / SRGB_GAMMA);
}

/** Normalization of the contrast S-curve (prd 3.20.6): `S(x) = (L(x) − low) · scale`. */
export type SCurveConstants = { readonly low: number; readonly scale: number };

/**
 * `L(x) = 1 / (1 + e^(−6 (x − pivot)))`; `low = L(0)`, `scale = 1 / (L(1) − L(0))`, so the
 * normalized curve maps 0 → 0 and 1 → 1 (prd 3.20.6).
 */
export function sCurveConstants(pivot: number): SCurveConstants {
  const logistic = (x: number): number => 1 / (1 + Math.exp(-CONTRAST_SLOPE * (x - pivot)));
  const low = logistic(0);
  return { low, scale: 1 / (logistic(1) - low) };
}
