import { rectSchema } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import { applyAffine } from '../src/faces/alignment';
import { analyzeFaces, NO_FACES } from '../src/faces/analyzer';
import {
  FACE_CROP_EXPAND,
  MAX_IDENTITY_FACES,
  MAX_LANDMARKED_FACES,
  NEUTRAL_EXPRESSION,
} from '../src/faces/constants';
import { aggregateExpressions, faceExpression } from '../src/faces/expression';
import { clipBox, faceCrop, normalizeBox } from '../src/faces/geometry';
import { face, FakeFaceRuntime, FakeIdentifier, shapes } from './faceHelpers';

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

  it('reads jawOpen from the jawOpen blendshape', () => {
    // prd 3.16.4
    expect(faceExpression({ jawOpen: 0.65 }).jawOpen).toBeCloseTo(0.65);
  });

  it('counts a wink as half-closed eyes', () => {
    expect(faceExpression({ eyeBlinkLeft: 1, eyeBlinkRight: 0 }).eyesOpen).toBeCloseTo(0.5);
  });

  it('treats missing or out-of-range blendshapes as 0..1-clamped scores', () => {
    const expr = faceExpression({ mouthSmileLeft: 1.4, eyeBlinkLeft: -0.2, jawOpen: 1.3 });

    expect(expr).toEqual({ smile: 0.5, eyesOpen: 1, jawOpen: 1 });
  });
});

describe('aggregateExpressions', () => {
  it('weights each face by its box area', () => {
    const expr = aggregateExpressions([
      { smile: 1, eyesOpen: 1, jawOpen: 0, weight: 3 },
      { smile: 0, eyesOpen: 0, jawOpen: 0, weight: 1 },
    ]);

    expect(expr.smile).toBeCloseTo(0.75);
    expect(expr.eyesOpen).toBeCloseTo(0.75);
  });

  it('weights jawOpen by box area like smile', () => {
    // prd 3.16.4: jawOpen area-weighted like smile
    const expr = aggregateExpressions([
      { smile: 0, eyesOpen: 1, jawOpen: 0.8, weight: 1 },
      { smile: 0, eyesOpen: 1, jawOpen: 0, weight: 3 },
    ]);

    expect(expr.jawOpen).toBeCloseTo(0.2);
  });

  it('returns the neutral expression when no face could be read', () => {
    expect(aggregateExpressions([])).toEqual(NEUTRAL_EXPRESSION);
    expect(NEUTRAL_EXPRESSION.jawOpen).toBe(0); // prd 3.16.4: mouth closed
  });

  it('ignores faces with a zero weight', () => {
    const expr = aggregateExpressions([
      { smile: 1, eyesOpen: 0, jawOpen: 1, weight: 0 },
      { smile: 0.2, eyesOpen: 0.9, jawOpen: 0.1, weight: 5 },
    ]);

    expect(expr).toEqual({ smile: 0.2, eyesOpen: 0.9, jawOpen: 0.1 });
  });
});

describe('analyzeFaces', () => {
  it('returns count 0 and no landmark calls when no face is detected', async () => {
    // prd 2.2: smile/eyesOpen/jawOpen are meaningful only when count > 0 (0 otherwise)
    const runtime = new FakeFaceRuntime([]);

    const faces = await analyzeFaces(runtime, IMG, new FakeIdentifier());

    expect(faces).toEqual({
      count: 0,
      boxes: [],
      smile: 0,
      eyesOpen: 0,
      jawOpen: 0,
      identities: [],
    });
    expect(faces).toEqual(NO_FACES);
    expect(runtime.crops).toHaveLength(0);
  });

  it('gives the normalized box and the expression of a single smiling face', async () => {
    const runtime = new FakeFaceRuntime([face(128, 96, 64, 48)], () => shapes(0.9, 0.1, 0.3));

    const faces = await analyzeFaces(runtime, IMG);

    expect(faces.count).toBe(1);
    expect(faces.boxes).toEqual([{ x: 0.25, y: 0.25, w: 0.125, h: 0.125 }]);
    expect(faces.smile).toBeCloseTo(0.9);
    expect(faces.eyesOpen).toBeCloseTo(0.9);
    expect(faces.jawOpen).toBeCloseTo(0.3); // prd 3.16.4
  });

  it('runs the landmarker on the enlarged crop around the detected box', async () => {
    const runtime = new FakeFaceRuntime([face(200, 150, 40, 50)]);

    await analyzeFaces(runtime, IMG);

    expect(runtime.crops).toEqual([faceCrop({ x: 200, y: 150, w: 40, h: 50 }, 512, 384)]);
  });

  it('lists several faces largest first and weights the expression by box area', async () => {
    const runtime = new FakeFaceRuntime([face(10, 10, 20, 20), face(300, 100, 60, 60)], (crop) =>
      crop.x > 200 ? shapes(1, 0, 0) : shapes(0, 1, 1),
    );

    const faces = await analyzeFaces(runtime, IMG);

    expect(faces.count).toBe(2);
    expect(faces.boxes[0]?.x).toBeCloseTo(300 / 512);
    expect(faces.boxes[1]?.x).toBeCloseTo(10 / 512);
    expect(faces.smile).toBeCloseTo(3600 / 4000);
    expect(faces.eyesOpen).toBeCloseTo(3600 / 4000);
    expect(faces.jawOpen).toBeCloseTo(400 / 4000); // prd 3.16.4: area-weighted like smile
  });

  it('drops detections below the confidence threshold', async () => {
    const runtime = new FakeFaceRuntime([face(10, 10, 50, 50, 0.3), face(100, 100, 50, 50)]);

    const faces = await analyzeFaces(runtime, IMG);

    expect(faces.count).toBe(1);
    expect(faces.boxes[0]?.x).toBeCloseTo(100 / 512);
  });

  it('counts every face but landmarks only the largest ones in a large group', async () => {
    const many = Array.from({ length: MAX_LANDMARKED_FACES + 3 }, (_, i) =>
      face(i * 60, 10, 20 + i, 20 + i),
    );
    const runtime = new FakeFaceRuntime(many);

    const faces = await analyzeFaces(runtime, IMG);

    expect(faces.count).toBe(MAX_LANDMARKED_FACES + 3);
    expect(faces.boxes).toHaveLength(MAX_LANDMARKED_FACES + 3);
    expect(runtime.crops).toHaveLength(MAX_LANDMARKED_FACES);
  });

  it('uses the neutral expression when the landmarker reads none of the faces', async () => {
    const runtime = new FakeFaceRuntime([face(10, 10, 20, 20)], () => null);

    const faces = await analyzeFaces(runtime, IMG);

    expect(faces).toMatchObject({ count: 1, ...NEUTRAL_EXPRESSION });
  });

  it('skips the unread faces when averaging the expression', async () => {
    const runtime = new FakeFaceRuntime(
      [face(10, 10, 100, 100), face(300, 10, 50, 50)],
      (_crop, i) => (i === 0 ? null : shapes(0.6, 0.2)),
    );

    const faces = await analyzeFaces(runtime, IMG);

    expect(faces.smile).toBeCloseTo(0.6);
    expect(faces.eyesOpen).toBeCloseTo(0.8);
  });

  it('clips a face at the border so its box stays a valid rect', async () => {
    // prd 3.3.5 / 3.8: core uses the boxes (area, framing), so they must be valid rects
    const runtime = new FakeFaceRuntime([face(480, -20, 60, 80)]);

    const faces = await analyzeFaces(runtime, IMG);

    expect(faces.boxes).toHaveLength(1);
    expect(rectSchema.safeParse(faces.boxes[0]).success).toBe(true);
    expect(faces.boxes[0]).toEqual({ x: 480 / 512, y: 0, w: 32 / 512, h: 60 / 384 });
  });
});

describe('analyzeFaces identities', () => {
  it('gives an L2-normalised identity aligned with its box when the face is large enough', async () => {
    // prd 3.16.3
    const runtime = new FakeFaceRuntime([face(128, 96, 64, 48)]);
    const identifier = new FakeIdentifier(() => Float32Array.from([3, 0, 4, 0]));

    const faces = await analyzeFaces(runtime, IMG, identifier);

    expect(faces.identities).toHaveLength(1);
    expect(faces.identities[0]?.[0]).toBeCloseTo(0.6);
    expect(faces.identities[0]?.[2]).toBeCloseTo(0.8);
  });

  it('aligns the face by mapping its keypoints onto the ArcFace template', async () => {
    // prd 3.16.3: 112×112 crop aligned by the 5 keypoints
    const runtime = new FakeFaceRuntime([face(200, 150, 40, 50)]);
    const identifier = new FakeIdentifier();

    await analyzeFaces(runtime, IMG, identifier);

    const crop = runtime.crops[0];
    const t = identifier.transforms[0];
    expect(crop && t).toBeTruthy();
    if (!crop || !t) return;
    const corner = applyAffine(t, { x: crop.x, y: crop.y });
    expect(corner.x).toBeCloseTo(0, 6);
    expect(corner.y).toBeCloseTo(0, 6);
    const end = applyAffine(t, { x: crop.x + crop.w, y: crop.y + crop.h });
    expect(end.x).toBeCloseTo(112, 6);
    expect(end.y).toBeCloseTo(112, 6);
  });

  it('gives null when the face box is below 0.3 % of the frame', async () => {
    // prd 3.16.3: 0.003 · 512 · 384 = 589.8 px²; 24×24 = 576 px² is below, 25×25 = 625 above
    const runtime = new FakeFaceRuntime([face(300, 10, 25, 25), face(10, 10, 24, 24)]);
    const identifier = new FakeIdentifier();

    const faces = await analyzeFaces(runtime, IMG, identifier);

    expect(faces.identities[0]).not.toBeNull();
    expect(faces.identities[1]).toBeNull();
    expect(identifier.transforms).toHaveLength(1);
  });

  it('embeds at most the five largest faces and leaves the others null', async () => {
    // prd 3.16.3: ≤ 5 largest faces
    const many = Array.from({ length: MAX_IDENTITY_FACES + 2 }, (_, i) =>
      face(i * 60, 100, 40 + i, 40 + i),
    );
    const runtime = new FakeFaceRuntime(many);
    const identifier = new FakeIdentifier();

    const faces = await analyzeFaces(runtime, IMG, identifier);

    expect(faces.identities).toHaveLength(MAX_IDENTITY_FACES + 2);
    expect(faces.identities.filter((v) => v !== null)).toHaveLength(MAX_IDENTITY_FACES);
    expect(faces.identities.slice(MAX_IDENTITY_FACES)).toEqual([null, null]);
    expect(identifier.transforms).toHaveLength(MAX_IDENTITY_FACES);
  });

  it('gives null when the landmarker has no keypoints for the face', async () => {
    const runtime = new FakeFaceRuntime([face(128, 96, 64, 48)], undefined, () => null);
    const identifier = new FakeIdentifier();

    const faces = await analyzeFaces(runtime, IMG, identifier);

    expect(faces.identities).toEqual([null]);
    expect(identifier.transforms).toHaveLength(0);
  });

  it('gives null when the landmarker cannot read the face', async () => {
    const runtime = new FakeFaceRuntime([face(128, 96, 64, 48)], () => null);

    const faces = await analyzeFaces(runtime, IMG, new FakeIdentifier());

    expect(faces.identities).toEqual([null]);
  });

  it('gives null when the keypoints are degenerate', async () => {
    const p = { x: 150, y: 120 };
    const runtime = new FakeFaceRuntime([face(128, 96, 64, 48)], undefined, () => [p, p, p, p, p]);

    const faces = await analyzeFaces(runtime, IMG, new FakeIdentifier());

    expect(faces.identities).toEqual([null]);
  });

  it('gives null when the identity model returns a non-finite embedding', async () => {
    const runtime = new FakeFaceRuntime([face(128, 96, 64, 48)]);
    const identifier = new FakeIdentifier(() => Float32Array.from([1, Number.NaN, 0, 0]));

    const faces = await analyzeFaces(runtime, IMG, identifier);

    expect(faces.identities).toEqual([null]);
  });

  it('gives all-null identities when the identity model is unavailable', async () => {
    // prd 3.16.3: model load failure → identities null, faces otherwise unchanged
    const runtime = new FakeFaceRuntime([face(128, 96, 64, 48), face(300, 10, 50, 50)]);

    const faces = await analyzeFaces(runtime, IMG, null);

    expect(faces.count).toBe(2);
    expect(faces.identities).toEqual([null, null]);
  });

  it('propagates an identity model failure so the worker can degrade', async () => {
    const runtime = new FakeFaceRuntime([face(128, 96, 64, 48)]);
    const identifier = new FakeIdentifier();
    identifier.embed = () => Promise.reject(new Error('ort failure'));

    await expect(analyzeFaces(runtime, IMG, identifier)).rejects.toThrow('ort failure');
  });
});
