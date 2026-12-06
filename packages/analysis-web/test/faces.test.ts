import { rectSchema } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import { analyzeFaces } from '../src/faces/analyzer';
import { FACE_CROP_EXPAND, MAX_LANDMARKED_FACES, NEUTRAL_EXPRESSION } from '../src/faces/constants';
import { aggregateExpressions, faceExpression } from '../src/faces/expression';
import { clipBox, faceCrop, normalizeBox } from '../src/faces/geometry';
import { face, FakeFaceRuntime, shapes } from './faceHelpers';

const IMG = { width: 512, height: 384 };

describe('clipBox', () => {
  it('keeps a box that lies inside the image', () => {
    const box = { x: 10, y: 20, w: 30, h: 40 };

    expect(clipBox(box, 512, 384)).toEqual(box);
  });

  it('clips a box that sticks out of the frame when the face is at the border', () => {
    const clipped = clipBox({ x: -10, y: 370, w: 40, h: 30 }, 512, 384);

    expect(clipped).toEqual({ x: 0, y: 370, w: 30, h: 14 });
  });

  it('returns null when the box is entirely outside the image', () => {
    expect(clipBox({ x: 600, y: 10, w: 20, h: 20 }, 512, 384)).toBeNull();
  });

  it('returns null when the box has a non-finite value', () => {
    expect(clipBox({ x: Number.NaN, y: 10, w: 20, h: 20 }, 512, 384)).toBeNull();
  });
});

describe('normalizeBox', () => {
  it('divides by the image size when the box is inside', () => {
    // prd 2.2: boxes are normalized rects in oriented source coordinates
    const rect = normalizeBox({ x: 128, y: 96, w: 64, h: 48 }, 512, 384);

    expect(rect).toEqual({ x: 0.25, y: 0.25, w: 0.125, h: 0.125 });
  });

  it('yields a rect valid for the core schema when the box touches the right/bottom edge', () => {
    const rect = normalizeBox({ x: 412.3, y: 284.7, w: 99.7, h: 99.3 }, 512, 384);

    expect(rectSchema.safeParse(rect).success).toBe(true);
  });
});

describe('faceCrop', () => {
  it('centers a square crop of expand × the longer box side on the face', () => {
    const crop = faceCrop({ x: 200, y: 150, w: 40, h: 50 }, 512, 384);

    const side = FACE_CROP_EXPAND * 50;
    expect(crop.w).toBeCloseTo(side);
    expect(crop.h).toBeCloseTo(side);
    expect(crop.x + crop.w / 2).toBeCloseTo(220);
    expect(crop.y + crop.h / 2).toBeCloseTo(175);
  });

  it('shifts the crop inside the image when the face is at the corner', () => {
    const crop = faceCrop({ x: 0, y: 0, w: 40, h: 40 }, 512, 384);

    expect(crop).toEqual({ x: 0, y: 0, w: 72, h: 72 });
  });

  it('caps the crop at the shorter image side when the face fills the frame', () => {
    const crop = faceCrop({ x: 50, y: 0, w: 380, h: 384 }, 512, 384);

    expect(crop.w).toBe(384);
    expect(crop.y).toBe(0);
    expect(crop.x).toBeGreaterThanOrEqual(0);
    expect(crop.x + crop.w).toBeLessThanOrEqual(512);
  });
});

describe('faceExpression', () => {
  it('averages both mouth corners for smile and both eyes for eyesOpen', () => {
    const expr = faceExpression({
      mouthSmileLeft: 0.8,
      mouthSmileRight: 0.6,
      eyeBlinkLeft: 0.1,
      eyeBlinkRight: 0.3,
    });

    expect(expr.smile).toBeCloseTo(0.7);
    expect(expr.eyesOpen).toBeCloseTo(0.8);
  });

  it('counts a wink as half-closed eyes', () => {
    expect(faceExpression({ eyeBlinkLeft: 1, eyeBlinkRight: 0 }).eyesOpen).toBeCloseTo(0.5);
  });

  it('treats missing or out-of-range blendshapes as 0..1-clamped scores', () => {
    const expr = faceExpression({ mouthSmileLeft: 1.4, eyeBlinkLeft: -0.2 });

    expect(expr).toEqual({ smile: 0.5, eyesOpen: 1 });
  });
});

describe('aggregateExpressions', () => {
  it('weights each face by its box area', () => {
    const expr = aggregateExpressions([
      { smile: 1, eyesOpen: 1, weight: 3 },
      { smile: 0, eyesOpen: 0, weight: 1 },
    ]);

    expect(expr.smile).toBeCloseTo(0.75);
    expect(expr.eyesOpen).toBeCloseTo(0.75);
  });

  it('returns the neutral expression when no face could be read', () => {
    expect(aggregateExpressions([])).toEqual(NEUTRAL_EXPRESSION);
  });

  it('ignores faces with a zero weight', () => {
    const expr = aggregateExpressions([
      { smile: 1, eyesOpen: 0, weight: 0 },
      { smile: 0.2, eyesOpen: 0.9, weight: 5 },
    ]);

    expect(expr).toEqual({ smile: 0.2, eyesOpen: 0.9 });
  });
});

describe('analyzeFaces', () => {
  it('returns count 0 and no landmark calls when no face is detected', () => {
    // prd 2.2: smile/eyesOpen are meaningful only when count > 0 (0 otherwise)
    const runtime = new FakeFaceRuntime([]);

    const faces = analyzeFaces(runtime, IMG);

    expect(faces).toEqual({ count: 0, boxes: [], smile: 0, eyesOpen: 0 });
    expect(runtime.crops).toHaveLength(0);
  });

  it('gives the normalized box and the expression of a single smiling face', () => {
    const runtime = new FakeFaceRuntime([face(128, 96, 64, 48)], () => shapes(0.9, 0.1));

    const faces = analyzeFaces(runtime, IMG);

    expect(faces.count).toBe(1);
    expect(faces.boxes).toEqual([{ x: 0.25, y: 0.25, w: 0.125, h: 0.125 }]);
    expect(faces.smile).toBeCloseTo(0.9);
    expect(faces.eyesOpen).toBeCloseTo(0.9);
  });

  it('runs the landmarker on the enlarged crop around the detected box', () => {
    const runtime = new FakeFaceRuntime([face(200, 150, 40, 50)]);

    analyzeFaces(runtime, IMG);

    expect(runtime.crops).toEqual([faceCrop({ x: 200, y: 150, w: 40, h: 50 }, 512, 384)]);
  });

  it('lists several faces largest first and weights the expression by box area', () => {
    const runtime = new FakeFaceRuntime([face(10, 10, 20, 20), face(300, 100, 60, 60)], (crop) =>
      crop.x > 200 ? shapes(1, 0) : shapes(0, 1),
    );

    const faces = analyzeFaces(runtime, IMG);

    expect(faces.count).toBe(2);
    expect(faces.boxes[0]?.x).toBeCloseTo(300 / 512);
    expect(faces.boxes[1]?.x).toBeCloseTo(10 / 512);
    expect(faces.smile).toBeCloseTo(3600 / 4000);
    expect(faces.eyesOpen).toBeCloseTo(3600 / 4000);
  });

  it('drops detections below the confidence threshold', () => {
    const runtime = new FakeFaceRuntime([face(10, 10, 50, 50, 0.3), face(100, 100, 50, 50)]);

    const faces = analyzeFaces(runtime, IMG);

    expect(faces.count).toBe(1);
    expect(faces.boxes[0]?.x).toBeCloseTo(100 / 512);
  });

  it('counts every face but landmarks only the largest ones in a large group', () => {
    const many = Array.from({ length: MAX_LANDMARKED_FACES + 3 }, (_, i) =>
      face(i * 60, 10, 20 + i, 20 + i),
    );
    const runtime = new FakeFaceRuntime(many);

    const faces = analyzeFaces(runtime, IMG);

    expect(faces.count).toBe(MAX_LANDMARKED_FACES + 3);
    expect(faces.boxes).toHaveLength(MAX_LANDMARKED_FACES + 3);
    expect(runtime.crops).toHaveLength(MAX_LANDMARKED_FACES);
  });

  it('uses the neutral expression when the landmarker reads none of the faces', () => {
    const runtime = new FakeFaceRuntime([face(10, 10, 20, 20)], () => null);

    const faces = analyzeFaces(runtime, IMG);

    expect(faces).toMatchObject({ count: 1, ...NEUTRAL_EXPRESSION });
  });

  it('skips the unread faces when averaging the expression', () => {
    const runtime = new FakeFaceRuntime(
      [face(10, 10, 100, 100), face(300, 10, 50, 50)],
      (_crop, i) => (i === 0 ? null : shapes(0.6, 0.2)),
    );

    const faces = analyzeFaces(runtime, IMG);

    expect(faces.smile).toBeCloseTo(0.6);
    expect(faces.eyesOpen).toBeCloseTo(0.8);
  });

  it('clips a face at the border so its box stays a valid rect', () => {
    // prd 3.3.5 / 3.8: core uses the boxes (area, framing), so they must be valid rects
    const runtime = new FakeFaceRuntime([face(480, -20, 60, 80)]);

    const faces = analyzeFaces(runtime, IMG);

    expect(faces.boxes).toHaveLength(1);
    expect(rectSchema.safeParse(faces.boxes[0]).success).toBe(true);
    expect(faces.boxes[0]).toEqual({ x: 480 / 512, y: 0, w: 32 / 512, h: 60 / 384 });
  });
});
