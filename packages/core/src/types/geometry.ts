import { z } from 'zod';

import { RECT_EPSILON } from '../constants';

/**
 * Normalized rectangle in source-image coordinates (after orientation): every field is 0..1,
 * `w`, `h` > 0 and the rectangle lies inside the frame (`x + w ≤ 1`, `y + h ≤ 1`).
 * Used by slide crops (prd 2.3) and face boxes (prd 2.2).
 */
export const rectSchema = z
  .object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    w: z.number().gt(0).max(1),
    h: z.number().gt(0).max(1),
  })
  .refine((r) => r.x + r.w <= 1 + RECT_EPSILON, {
    message: 'rect must fit horizontally: x + w <= 1',
    path: ['w'],
  })
  .refine((r) => r.y + r.h <= 1 + RECT_EPSILON, {
    message: 'rect must fit vertically: y + h <= 1',
    path: ['h'],
  });

/** Normalized rectangle (0..1 source coordinates), see {@link rectSchema}. */
export type Rect = Readonly<z.infer<typeof rectSchema>>;

/**
 * The whole frame; the only valid crop for a `fit` slide (prd 2.3, prd 3.8.5). Framing must emit
 * these exact values for `fit` slides: the plan schema compares with exact equality (no epsilon).
 */
export const FULL_FRAME: Rect = Object.freeze({ x: 0, y: 0, w: 1, h: 1 });
