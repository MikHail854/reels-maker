import { describe, expect, it } from 'vitest';

import {
  type Affine,
  type AlignmentKeypoints,
  applyAffine,
  ARCFACE_TEMPLATE_112,
  identityInput,
  identityVector,
  keypointsFromLandmarks,
  type NormalizedLandmark,
  type Point,
  similarityTransform,
} from '../src/faces/alignment';
import { ALIGNMENT_LANDMARKS, EYE_CORNER_LANDMARKS } from '../src/faces/constants';

/** Similarity with rotation `deg`, scale `s` and shift (tx, ty). */
function similarity(deg: number, s: number, tx: number, ty: number): Affine {
  const r = (deg * Math.PI) / 180;
  const cos = s * Math.cos(r);
  const sin = s * Math.sin(r);
  return { a: cos, b: sin, c: -sin, d: cos, e: tx, f: ty };
}

/** The inverse of a similarity (template → image), to build synthetic keypoints. */
function inverse(t: Affine): Affine {
  const det = t.a * t.d - t.b * t.c;
  const a = t.d / det;
  const b = -t.b / det;
  const c = -t.c / det;
  const d = t.a / det;
  return { a, b, c, d, e: -(a * t.e + c * t.f), f: -(b * t.e + d * t.f) };
}

function keypointsUnder(t: Affine): AlignmentKeypoints {
  return ARCFACE_TEMPLATE_112.map((p) => applyAffine(t, p)) as unknown as AlignmentKeypoints;
}

function expectNear(actual: Point, expected: Point, digits = 9): void {
  expect(actual.x).toBeCloseTo(expected.x, digits);
  expect(actual.y).toBeCloseTo(expected.y, digits);
}

describe('similarityTransform', () => {
  // prd 3.16.3: keypoints → similarity transform → 112×112 ArcFace template
  it.each([
    ['upright and shifted', 0, 1, 100, 40],
    ['rolled 25° and scaled ×3', 25, 3, 210.5, 87.25],
    ['upside down and shrunk', 180, 0.4, 300, 300],
    ['rolled −70° and scaled ×0.9', -70, 0.9, 12, 400],
  ])('maps synthetic keypoints exactly onto the template when the face is %s', (...args) => {
    const [, deg, s, tx, ty] = args;
    const imageToTemplate = similarity(deg, s, tx, ty);
    const keypoints = keypointsUnder(inverse(imageToTemplate));

    const t = similarityTransform(keypoints);

    expect(t).not.toBeNull();
    if (t === null) return;
    keypoints.forEach((p, i) => expectNear(applyAffine(t, p), ARCFACE_TEMPLATE_112[i] as Point));
  });

  it('keeps a proper rotation (no reflection) when the keypoints are mirrored', () => {
    const mirrored = ARCFACE_TEMPLATE_112.map((p) => ({ x: 112 - p.x, y: p.y }));

    const t = similarityTransform(mirrored);

    expect(t).not.toBeNull();
    if (t === null) return;
    expect(t.a * t.d - t.b * t.c).toBeGreaterThan(0); // det > 0: rotation + scale only
  });

  it('gives the least-squares fit when the keypoints are noisy', () => {
    const noisy = ARCFACE_TEMPLATE_112.map((p, i) => ({ x: p.x + (i % 2 ? 1 : -1), y: p.y }));

    const t = similarityTransform(noisy);

    expect(t).not.toBeNull();
    if (t === null) return;
    const mean = (pts: ReadonlyArray<Point>) => ({
      x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
      y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
    });
    // the centroid always maps onto the template centroid
    expectNear(applyAffine(t, mean(noisy)), mean(ARCFACE_TEMPLATE_112), 9);
  });

  it('returns null when all keypoints coincide', () => {
    const p = { x: 10, y: 10 };

    expect(similarityTransform([p, p, p, p, p])).toBeNull();
  });

  it('returns null when a keypoint is not finite', () => {
    const points = [...ARCFACE_TEMPLATE_112];
    points[2] = { x: Number.NaN, y: 3 };

    expect(similarityTransform(points)).toBeNull();
  });

  it('returns null when the point counts differ', () => {
    expect(similarityTransform(ARCFACE_TEMPLATE_112.slice(0, 4))).toBeNull();
  });
});

describe('keypointsFromLandmarks', () => {
  const crop = { x: 100, y: 50, w: 200, h: 200 };

  function mesh(size: number, set: Readonly<Record<number, NormalizedLandmark>>) {
    return Array.from({ length: size }, (_, i) => set[i] ?? { x: 0.5, y: 0.5 });
  }

  it('maps the iris centres, nose tip and mouth corners from crop to image pixels', () => {
    const L = ALIGNMENT_LANDMARKS;
    const landmarks = mesh(478, {
      [L.rightEye]: { x: 0.3, y: 0.4 },
      [L.leftEye]: { x: 0.7, y: 0.4 },
      [L.noseTip]: { x: 0.5, y: 0.55 },
      [L.rightMouth]: { x: 0.35, y: 0.75 },
      [L.leftMouth]: { x: 0.65, y: 0.75 },
    });

    const k = keypointsFromLandmarks(landmarks, crop);

    expect(k).toEqual([
      { x: 160, y: 130 },
      { x: 240, y: 130 },
      { x: 200, y: 160 },
      { x: 170, y: 200 },
      { x: 230, y: 200 },
    ]);
  });

  it('uses the eye-corner midpoints when the mesh has no iris points', () => {
    const C = EYE_CORNER_LANDMARKS;
    const landmarks = mesh(468, {
      [C.rightEye[0]]: { x: 0.2, y: 0.4 },
      [C.rightEye[1]]: { x: 0.4, y: 0.4 },
      [C.leftEye[0]]: { x: 0.6, y: 0.42 },
      [C.leftEye[1]]: { x: 0.8, y: 0.42 },
    });

    const k = keypointsFromLandmarks(landmarks, crop);

    expect(k?.[0]).toEqual({ x: 160, y: 130 });
    expect(k?.[1]?.x).toBeCloseTo(240);
    expect(k?.[1]?.y).toBeCloseTo(134);
  });

  it('returns null when the mesh lacks a keypoint', () => {
    expect(keypointsFromLandmarks(mesh(100, {}), crop)).toBeNull();
  });
});

describe('identityInput', () => {
  it('splits RGBA into RGB planes of 0..255 floats and drops alpha', () => {
    const rgba = new Uint8ClampedArray(112 * 112 * 4);
    rgba.set([10, 20, 30, 255], 0);
    rgba.set([40, 50, 60, 7], 4 * (112 * 112 - 1));

    const t = identityInput(rgba);

    const plane = 112 * 112;
    expect(t).toHaveLength(3 * plane);
    expect([t[0], t[plane], t[2 * plane]]).toEqual([10, 20, 30]);
    expect([t[plane - 1], t[2 * plane - 1], t[3 * plane - 1]]).toEqual([40, 50, 60]);
  });

  it('throws when the crop is not 112×112', () => {
    expect(() => identityInput(new Uint8ClampedArray(16))).toThrow();
  });
});

describe('identityVector', () => {
  it('L2-normalises the raw embedding', () => {
    // prd 3.16.3: identities are L2-normalised
    const v = identityVector(Float32Array.from([3, 0, 0, 4]), 4);

    expect(v?.[0]).toBeCloseTo(0.6);
    expect(v?.[3]).toBeCloseTo(0.8);
  });

  it.each([
    ['has the wrong dimension', Float32Array.from([1, 0, 0])],
    ['is all zero', new Float32Array(4)],
    ['has an infinite value', Float32Array.from([1, Number.POSITIVE_INFINITY, 0, 0])],
  ])('returns null when the embedding %s', (_label, raw) => {
    expect(identityVector(raw, 4)).toBeNull();
  });
});
