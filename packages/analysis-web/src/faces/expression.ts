/**
 * smile / eyesOpen from Face Landmarker blendshapes (pure; prd 2.2, prd 3.5 faceTerm).
 *
 * Per face (same definition as the T3 spike, `spikes/ml/src/faces.ts`):
 * - smile = mean(mouthSmileLeft, mouthSmileRight)
 * - eyesOpen = 1 − mean(eyeBlinkLeft, eyeBlinkRight) (a wink counts as half-closed)
 *
 * Per image: mean over the landmarked faces weighted by box area, so the main subject dominates a
 * small face in the background (prd 3.5 scores the photo, not each person).
 */
import { NEUTRAL_EXPRESSION } from './constants';

/** Blendshape name → score 0..1 (MediaPipe category names, e.g. `mouthSmileLeft`). */
export type Blendshapes = Readonly<Record<string, number>>;

/** Facial expression, both values 0..1. */
export type Expression = { readonly smile: number; readonly eyesOpen: number };

/** A face's expression with its weight (box area, any unit). */
export type WeightedExpression = Expression & { readonly weight: number };

function score(shapes: Blendshapes, name: string): number {
  const v = shapes[name];
  return v === undefined || !Number.isFinite(v) ? 0 : Math.min(1, Math.max(0, v));
}

/** Expression of one face; a missing blendshape counts as 0 (not smiling / not blinking). */
export function faceExpression(shapes: Blendshapes): Expression {
  return {
    smile: (score(shapes, 'mouthSmileLeft') + score(shapes, 'mouthSmileRight')) / 2,
    eyesOpen: 1 - (score(shapes, 'eyeBlinkLeft') + score(shapes, 'eyeBlinkRight')) / 2,
  };
}

/**
 * Area-weighted mean expression; {@link NEUTRAL_EXPRESSION} when there is nothing to average
 * (no landmarked face, or all weights 0).
 */
export function aggregateExpressions(faces: ReadonlyArray<WeightedExpression>): Expression {
  let total = 0;
  let smile = 0;
  let eyesOpen = 0;
  for (const f of faces) {
    if (!(f.weight > 0)) continue;
    total += f.weight;
    smile += f.weight * f.smile;
    eyesOpen += f.weight * f.eyesOpen;
  }
  if (total === 0) return NEUTRAL_EXPRESSION;
  return {
    smile: Math.min(1, Math.max(0, smile / total)),
    eyesOpen: Math.min(1, Math.max(0, eyesOpen / total)),
  };
}
