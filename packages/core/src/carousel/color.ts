/**
 * Slide color identity (prd 3.20.2). The per-photo estimate, carousel harmonization and strength
 * live in `./enhance` (prd 3.20.3–3.20.5).
 */
import type { SlideColor } from '../types/plan';

/**
 * No correction at all (prd 3.20.2): unit WB gains, full-range levels, gamma 1, no local tone,
 * contrast or vibrance. Used for photos without `tone` (prd 3.20.1) and for slides whose enhance
 * is off (prd 3.20.5).
 */
export const IDENTITY_COLOR: SlideColor = Object.freeze({
  wbGain: Object.freeze([1, 1, 1] as const),
  black: 0,
  white: 1,
  gamma: 1,
  shadows: 0,
  highlights: 0,
  contrast: 0,
  pivot: 0.5,
  vibrance: 0,
});
