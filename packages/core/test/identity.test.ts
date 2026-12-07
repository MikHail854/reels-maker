// eslint-disable-next-line no-restricted-imports -- micro-benchmark clock
import { performance } from 'node:perf_hooks';

import { describe, expect, it } from 'vitest';

import {
  analyzeIdentities,
  clusterVectors,
  FACE_IDENTITY_DIM,
  FACE_SAME_PERSON_COSINE,
  type IdentityPhoto,
  memberMinPhotos,
  mulberry32,
  type Rect,
  type Rng,
} from '../src/index';
import { makeFaces } from './factories';

const DIM = FACE_IDENTITY_DIM;

/** Identity vector with `cos` to the axis-0 unit vector, the rest along `axis` (≥ 1). */
function vec(cos: number, axis = 1): number[] {
  const v = new Array<number>(DIM).fill(0);
  v[0] = cos;
  v[axis] = Math.sqrt(1 - cos * cos);
  return v;
}

/** Unit vector along `axis`. */
function axisVec(axis: number): number[] {
  const v = new Array<number>(DIM).fill(0);
  v[axis] = 1;
  return v;
}

/** Square face box with area `area` (fraction of the frame). */
function box(area: number): Rect {
  const side = Math.sqrt(area);
  return { x: 0, y: 0, w: side, h: side };
}

type FaceSpec = { readonly area: number; readonly id: ReadonlyArray<number> | null };

function photo(id: string, faces: ReadonlyArray<FaceSpec>): IdentityPhoto {
  return {
    id,
    faces: makeFaces({ boxes: faces.map((f) => box(f.area)), identities: faces.map((f) => f.id) }),
  };
}

/** `count` photos with one 5 % face of identity `v`, ids `${prefix}${i}`. */
function photosOf(prefix: string, count: number, v: ReadonlyArray<number>): IdentityPhoto[] {
  return Array.from({ length: count }, (_, i) => photo(`${prefix}${i}`, [{ area: 0.05, id: v }]));
}

function matrix(rows: ReadonlyArray<ReadonlyArray<number>>): Float32Array {
  const m = new Float32Array(rows.length * DIM);
  rows.forEach((r, i) => m.set(r, i * DIM));
  return m;
}

describe('clusterVectors', () => {
  // prd 3.16.3: single-link union — a chain joins even when its ends are dissimilar
  it('joins a chain whose ends are below the threshold when each link is above it', () => {
    const rows = [axisVec(0), vec(0.5, 1), axisVec(1)]; // a·b 0.5, b·c 0.87, a·c 0

    const ids = clusterVectors(matrix(rows), 3, DIM, FACE_SAME_PERSON_COSINE);

    expect([...ids]).toEqual([0, 0, 0]);
  });

  // prd 3.16.3: cosine ≥ threshold links (0.5 is exact in float32)
  it('links two faces when their cosine equals the threshold exactly', () => {
    const rows = [axisVec(0), vec(0.5)];

    const ids = clusterVectors(matrix(rows), 2, DIM, 0.5);

    expect([...ids]).toEqual([0, 0]);
  });

  // prd 3.16.3
  it('keeps two faces apart when their cosine is just below the threshold', () => {
    const rows = [axisVec(0), vec(0.4999)];

    const ids = clusterVectors(matrix(rows), 2, DIM, 0.5);

    expect([...ids]).toEqual([0, 1]);
  });

  // prd 3.16.3: stable ids by first appearance
  it('numbers clusters by first appearance in row order', () => {
    const rows = [axisVec(5), axisVec(3), axisVec(5), axisVec(9), axisVec(3)];

    const ids = clusterVectors(matrix(rows), 5, DIM, FACE_SAME_PERSON_COSINE);

    expect([...ids]).toEqual([0, 1, 0, 2, 1]);
  });

  it('returns no ids for no rows', () => {
    expect(clusterVectors(new Float32Array(0), 0, DIM, FACE_SAME_PERSON_COSINE)).toHaveLength(0);
  });
});

describe('memberMinPhotos', () => {
  // prd 3.16.3: max(3, ceil(0.03 · photosWithFaces))
  it('is 3 up to 100 photos with faces and ceil(3 %) above', () => {
    expect(memberMinPhotos(0)).toBe(3);
    expect(memberMinPhotos(100)).toBe(3);
    expect(memberMinPhotos(101)).toBe(4);
    expect(memberMinPhotos(1000)).toBe(30);
  });
});

describe('analyzeIdentities', () => {
  // prd 3.16.3: a cluster in ≥ 3 distinct photos is a trip member
  it('marks a person seen in 3 photos as a member and one seen in 2 as a stranger', () => {
    const photos = [...photosOf('m', 3, axisVec(1)), ...photosOf('s', 2, axisVec(2))];

    const r = analyzeIdentities(photos);

    expect(r.byId.get('m0')?.faces).toEqual([{ cluster: 0, member: true }]);
    expect(r.byId.get('s1')?.faces).toEqual([{ cluster: 1, member: false }]);
    expect(r.clusterCount).toBe(2);
  });

  // prd 3.16.3: distinct photos — two faces of one cluster in one photo count once
  it('counts a cluster once per photo when it has several faces there', () => {
    const v = axisVec(1);
    const photos = [
      photo('a', [
        { area: 0.05, id: v },
        { area: 0.04, id: v },
      ]),
      photo('b', [{ area: 0.05, id: v }]),
    ];

    const r = analyzeIdentities(photos);

    expect(r.byId.get('a')?.faces.every((f) => !f.member)).toBe(true);
  });

  // prd 3.16.3: the member threshold grows with photosWithFaces
  it('requires 4 photos when 101 photos have identities', () => {
    const member = photosOf('m', 3, axisVec(1));
    const others = Array.from({ length: 98 }, (_, i) =>
      photo(`o${i}`, [{ area: 0.05, id: axisVec(2 + i) }]),
    );

    const r = analyzeIdentities([...member, ...others]);

    expect(r.photosWithFaces).toBe(101);
    expect(r.memberMinPhotos).toBe(4);
    expect(r.byId.get('m0')?.faces[0]?.member).toBe(false);
  });

  // prd 3.16.3: memberFace / strangerFace per photo
  it('reports the largest member and stranger face areas of a photo', () => {
    const photos = [
      ...photosOf('m', 2, axisVec(1)),
      photo('x', [
        { area: 0.06, id: axisVec(2) },
        { area: 0.04, id: axisVec(1) },
        { area: 0.03, id: axisVec(3) },
      ]),
    ];

    const x = analyzeIdentities(photos).byId.get('x');

    expect(x?.memberFace).toBeCloseTo(0.04, 12);
    expect(x?.strangerFace).toBeCloseTo(0.06, 12);
    expect(x?.hasIdentities).toBe(true);
  });

  // prd 3.16.3: faces with a null identity are neither member nor stranger
  it('ignores faces without identity for member and stranger areas', () => {
    const photos = [
      ...photosOf('m', 3, axisVec(1)),
      photo('n', [
        { area: 0.2, id: null },
        { area: 0.02, id: axisVec(1) },
      ]),
      photo('e', [{ area: 0.2, id: null }]),
    ];

    const r = analyzeIdentities(photos);

    expect(r.byId.get('n')?.memberFace).toBeCloseTo(0.02, 12);
    expect(r.byId.get('n')?.strangerFace).toBeNull();
    expect(r.byId.get('n')?.faces[0]).toEqual({ cluster: null, member: false });
    expect(r.byId.get('e')).toEqual({
      faces: [{ cluster: null, member: false }],
      memberFace: null,
      strangerFace: null,
      unknownFace: expect.closeTo(0.2, 12) as number,
      hasIdentities: false,
      tripHasMembers: true,
    });
    expect(r.photosWithFaces).toBe(4);
  });

  it('gives a photo without faces an empty identity view', () => {
    const r = analyzeIdentities([{ id: 'p', faces: null }]);

    expect(r.byId.get('p')).toEqual({
      faces: [],
      memberFace: null,
      strangerFace: null,
      unknownFace: null,
      hasIdentities: false,
      tripHasMembers: false,
    });
  });

  // prd 3.16.3: unknownFace = largest face with a null identity
  it('reports the largest face without identity as unknownFace', () => {
    const photos = [
      ...photosOf('m', 3, axisVec(1)),
      photo('n', [
        { area: 0.03, id: null },
        { area: 0.05, id: null },
        { area: 0.2, id: axisVec(1) },
      ]),
    ];

    const n = analyzeIdentities(photos).byId.get('n');

    expect(n?.unknownFace).toBeCloseTo(0.05, 12);
    expect(analyzeIdentities(photos).byId.get('m0')?.unknownFace).toBeNull();
  });

  // prd 3.16.3: tripHasMembers on every kept photo, also on photos without faces
  it('sets tripHasMembers on every photo when some cluster is a member', () => {
    const photos = [...photosOf('m', 3, axisVec(1)), { id: 'bare', faces: null }];

    const r = analyzeIdentities(photos);

    expect([...r.byId.values()].every((p) => p.tripHasMembers)).toBe(true);
  });

  // prd 3.16.3
  it('clears tripHasMembers when no cluster reaches the member threshold', () => {
    const photos = [...photosOf('a', 2, axisVec(1)), ...photosOf('b', 2, axisVec(2))];

    const r = analyzeIdentities(photos);

    expect([...r.byId.values()].some((p) => p.tripHasMembers)).toBe(false);
  });

  // prd 3.16.3: members are counted over kept photos only
  it('clears tripHasMembers when an excluded photo held the third member photo', () => {
    const photos = photosOf('m', 3, axisVec(1));

    const r = analyzeIdentities(photos, new Set(['m0']));

    expect(r.byId.get('m1')?.tripHasMembers).toBe(false);
  });

  // prd 3.16.3: clustering over kept photos only
  it('clusters only kept photos when some are excluded', () => {
    const photos = photosOf('m', 3, axisVec(1));

    const r = analyzeIdentities(photos, new Set(['m2']));

    expect(r.byId.get('m0')?.faces[0]?.member).toBe(false);
    expect(r.byId.has('m2')).toBe(false);
    expect(r.photosWithFaces).toBe(2);
  });

  // prd 3.16.3: an excluded photo cannot bridge a single-link chain of kept faces
  it('splits a chain when the excluded photo held its middle link', () => {
    const photos = [
      photo('a', [{ area: 0.05, id: axisVec(0) }]),
      photo('b', [{ area: 0.05, id: vec(0.5, 1) }]),
      photo('c', [{ area: 0.05, id: axisVec(1) }]),
    ];

    const all = analyzeIdentities(photos);
    const kept = analyzeIdentities(photos, new Set(['b']));

    expect(all.clusterCount).toBe(1);
    expect(kept.clusterCount).toBe(2);
    expect(kept.byId.get('c')?.faces[0]?.cluster).toBe(1);
  });

  it('recomputes when the threshold changes', () => {
    const photos = [...photosOf('a', 2, axisVec(0)), ...photosOf('b', 1, vec(0.6))];

    const loose = analyzeIdentities(photos, new Set(), 0.5);
    const strict = analyzeIdentities(photos, new Set(), 0.7);

    expect(loose.clusterCount).toBe(1);
    expect(strict.clusterCount).toBe(2);
  });

  // prd 3.16.3: deterministic — the same input gives the same clusters
  it('gives the same clusters on a repeated call with new photo objects', () => {
    const photos = [...photosOf('s', 2, axisVec(2)), ...photosOf('m', 3, axisVec(1))];

    const first = analyzeIdentities(photos);
    const again = analyzeIdentities(photos.map((p) => ({ ...p, faces: p.faces })));

    expect([...again.byId.entries()]).toEqual([...first.byId.entries()]);
    expect(first.byId.get('m0')?.faces[0]).toEqual({ cluster: 1, member: true });
  });
});

/** Random unit vector (seeded). */
function randomUnit(rng: Rng): number[] {
  const v = Array.from({ length: DIM }, () => rng() - 0.5);
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
}

/** `base` plus noise, normalised: cosine ≈ 0.75 to `base` (an SFace-like same-person spread). */
function near(base: ReadonlyArray<number>, rng: Rng): number[] {
  const noise = randomUnit(rng);
  const v = base.map((x, i) => x + 0.85 * (noise[i] ?? 0));
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
}

/**
 * 3000 photos; a `withFaces` share has 2 faces (else none): 70 % of faces from 4 trip members,
 * the rest one-off strangers.
 */
function bigTrip(withFaces = 1): IdentityPhoto[] {
  const rng = mulberry32(11);
  const members = Array.from({ length: 4 }, () => randomUnit(rng));
  const face = () =>
    rng() < 0.7 ? near(members[Math.floor(rng() * 4)] ?? [], rng) : randomUnit(rng);
  return Array.from({ length: 3000 }, (_, i) =>
    rng() < withFaces
      ? photo(`p${i}`, [
          { area: 0.05, id: face() },
          { area: 0.02, id: face() },
        ])
      : { id: `p${i}`, faces: null },
  );
}

describe('analyzeIdentities performance', () => {
  // prd §5 (2 s plan rebuild), prd 3.16.3: 3000 photos × 2 faces
  // Worst case: every photo has 2 embeddable faces (18 M pairs); runs once per feature set.
  it('clusters 6000 faces of a 3000-photo trip cold in under 5 s', () => {
    const photos = bigTrip();

    const start = performance.now();
    const r = analyzeIdentities(photos);
    const elapsedMs = performance.now() - start;

    console.info(`identity clustering 3000×2 faces (cold): ${elapsedMs.toFixed(0)} ms`);
    expect(elapsedMs).toBeLessThan(5000);
    const members = new Set(
      [...r.byId.values()].flatMap((p) => p.faces.filter((f) => f.member).map((f) => f.cluster)),
    );
    expect(members.size).toBe(4);
  });

  // prd §5: a typical trip — faces in ~30 % of the photos
  it('clusters a 3000-photo trip with faces in 30 % of the photos cold in under 1 s', () => {
    const photos = bigTrip(0.3);

    const start = performance.now();
    const r = analyzeIdentities(photos);
    const elapsedMs = performance.now() - start;

    console.info(
      `identity clustering 3000 photos, ${r.photosWithFaces}×2 faces (cold): ${elapsedMs.toFixed(0)} ms`,
    );
    expect(elapsedMs).toBeLessThan(1000);
  });

  // prd §5, prd 3.9.4: rebuilds with another kept set reuse the memoised full clustering
  it('re-clusters a changed kept set of the same trip in under 200 ms', () => {
    const photos = bigTrip();
    analyzeIdentities(photos); // full clustering, memoised
    const excluded = new Set(photos.filter((_, i) => i % 7 === 0).map((p) => p.id));

    const start = performance.now();
    const r = analyzeIdentities(photos, excluded);
    const elapsedMs = performance.now() - start;

    console.info(`identity re-clustering, changed kept set: ${elapsedMs.toFixed(0)} ms`);
    expect(elapsedMs).toBeLessThan(200);
    expect(r.byId.size).toBe(photos.length - excluded.size);
  });
});
