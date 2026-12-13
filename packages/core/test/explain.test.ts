import { beforeEach, describe, expect, it } from 'vitest';

import {
  buildPlan,
  type BuildPlanInput,
  COVER_WEIGHT_AESTHETIC,
  COVER_WEIGHT_QUALITY,
  DEBUG_EMBEDDING_DECIMALS,
  type DebugRow,
  explainCarousels,
  explainPlan,
  FACE_IDENTITY_DIM,
  faceTerm,
  type MediaItem,
  type PhotoItem,
  qualityScore,
  SUMMARY_KEY,
} from '../src/index';
import {
  BASE_TIME_MS,
  makeDistinctPhotos,
  makeExcluded,
  makeFaces,
  makeFeatures,
  makeOverrides,
  makePhoto,
  makeVideo,
  resetFactories,
  unitVector,
} from './factories';

const DAY_MS = 86_400_000;

function input(
  items: ReadonlyArray<MediaItem>,
  patch: Partial<BuildPlanInput> = {},
): BuildPlanInput {
  return {
    items,
    preExcluded: [],
    undated: [],
    settings: { carouselSize: 3, look: 'natural', seed: 7 },
    geo: null,
    fallbackOffsetMin: 0,
    overrides: makeOverrides(),
    ...patch,
  };
}

function withFeatures(photo: PhotoItem, patch: Partial<NonNullable<PhotoItem['features']>>) {
  return { ...photo, features: { ...makeFeatures(), ...photo.features, ...patch } };
}

function rowOf(rows: ReadonlyArray<DebugRow>, id: string | undefined): DebugRow | undefined {
  return rows.find((r) => r.itemId === id);
}

/**
 * Two days of distinct photos (two chapter carousels + summary), a near-duplicate of the first
 * photo, a document suspect, an ingest-excluded copy, an undated photo and a video. Day 1 has 7
 * photos so each chapter keeps ≥ 3 candidates at or above the P50 floor (prd 3.16.5).
 */
function trip() {
  const day1 = makeDistinctPhotos(7, BASE_TIME_MS);
  const day2 = makeDistinctPhotos(6, BASE_TIME_MS + DAY_MS, {}, 7);
  const [first, second] = day1 as [PhotoItem, PhotoItem];
  day1[1] = withFeatures(second, { embedding: first.features?.embedding ?? null, aesthetic: 3.4 });
  day2[5] = withFeatures(day2[5] as PhotoItem, {
    zeroShot: { travel: 0.2, screenshot: 0.05, document: 0.7, accidental: 0.05 },
  });
  const copy = makePhoto({ capturedAt: BASE_TIME_MS + 30_000 });
  const video = makeVideo({ capturedAt: BASE_TIME_MS + 2 * 60_000 + 30_000 });
  const items = [...day1, video, copy, ...day2];
  return {
    day1,
    day2,
    copy,
    video,
    input: input(items, {
      preExcluded: [makeExcluded(copy.id, 'exact_duplicate', first.id)],
      undated: [day2[4]?.id ?? ''],
    }),
  };
}

beforeEach(() => {
  resetFactories();
});

describe('explainPlan', () => {
  // prd 3.14.1
  it('returns one row per photo in item order when the trip has videos', () => {
    const t = trip();

    const rows = explainPlan(t.input, buildPlan(t.input));

    const photoIds = t.input.items.filter((i) => i.kind === 'photo').map((i) => i.id);
    expect(rows.map((r) => r.itemId)).toEqual(photoIds);
    expect(rowOf(rows, t.video.id)).toBeUndefined();
    expect(rowOf(rows, t.day1[2]?.id)?.relativePath).toBe(t.day1[2]?.relativePath);
  });

  // prd 3.14.1: summary roles win over chapter roles, cover = slide 0
  it('assigns carousel roles that agree with the slides of the built plan', () => {
    const t = trip();
    const plan = buildPlan(t.input);

    const rows = explainPlan(t.input, plan);

    const summary = plan.summary?.carousel.slides.map((s) => s.itemId) ?? [];
    expect(summary.length).toBeGreaterThan(0);
    expect(rowOf(rows, summary[0])?.role).toBe('summary_cover');
    for (const id of summary.slice(1)) expect(rowOf(rows, id)?.role).toBe('summary_slide');
    for (const ch of plan.chapters) {
      const slides = ch.carousel?.slides.map((s) => s.itemId) ?? [];
      slides.forEach((id, i) => {
        const role = rowOf(rows, id)?.role;
        if (summary.includes(id)) return;
        expect(role).toBe(i === 0 ? 'chapter_cover' : 'chapter_slide');
      });
      for (const id of ch.itemIds.filter((i) => i !== t.video.id)) {
        expect(rowOf(rows, id)?.chapterId).toBe(ch.id);
      }
    }
  });

  // prd 3.7.2, prd 3.14.1
  it('reports cover scores under which each chapter cover is the best candidate', () => {
    const t = trip();
    const plan = buildPlan(t.input);

    const rows = explainPlan(t.input, plan);

    for (const ch of plan.chapters) {
      const cover = rowOf(rows, ch.carousel?.coverId)?.cover ?? -1;
      const candidates = rows.filter(
        (r) => r.chapterId === ch.id && r.role !== 'suspect' && r.role !== 'excluded',
      );
      for (const r of candidates) expect(cover).toBeGreaterThanOrEqual(r.cover);
    }
  });

  // prd 3.7.2, prd 3.15.4, prd 3.14.1
  it('reports cover as 0.35·aestheticNorm + 0.65·quality, and quality alone without aesthetic', () => {
    const [a, b] = makeDistinctPhotos(2, BASE_TIME_MS) as [PhotoItem, PhotoItem];
    const data = input([withFeatures(a, { aesthetic: 6.2 }), withFeatures(b, { aesthetic: null })]);

    const rows = explainPlan(data, buildPlan(data));

    const ra = rowOf(rows, a.id);
    const rb = rowOf(rows, b.id);
    expect(ra?.terms.aesthetic).toBe(0.5); // the only scored photo of the trip
    expect(ra?.cover).toBeCloseTo(
      COVER_WEIGHT_AESTHETIC * 0.5 +
        COVER_WEIGHT_QUALITY * qualityScore(a.features!, ra?.terms.subjectSharpNorm ?? null, null),
      10,
    );
    expect(rb?.terms.aesthetic).toBeNull();
    expect(rb?.cover).toBeCloseTo(rb?.quality ?? NaN, 10);
  });

  // prd 3.14.1, prd 3.4, prd 3.3.6, prd 3.1
  it('marks excluded, suspect, alternate and undated photos from the plan lists', () => {
    const t = trip();
    const plan = buildPlan(t.input);

    const rows = explainPlan(t.input, plan);

    const dup = rowOf(rows, t.day1[1]?.id);
    expect(dup).toMatchObject({
      role: 'excluded',
      excludeReason: 'near_duplicate',
      duplicateOf: t.day1[0]?.id,
      chapterId: null,
    });
    expect(rowOf(rows, t.copy.id)).toMatchObject({
      role: 'excluded',
      excludeReason: 'exact_duplicate',
    });
    expect(rowOf(rows, t.day2[5]?.id)?.role).toBe('suspect');
    const altId = plan.chapters[0]?.alternates.find((id) => id !== t.day1[1]?.id);
    expect(rowOf(rows, altId)?.role).toBe('alternate');
    // prd 3.14.1: undated beats alternate (day2[4] is not a slide: lower aesthetic than 0..2)
    expect(rowOf(rows, t.day2[4]?.id)?.role).toBe('undated');
    expect(rows.find((r) => r.role === 'kept')).toBeUndefined();
  });

  // prd 3.3 (P95), prd 3.15.2 (P50 tile) over the analysed set, prd 3.5
  it('computes quality against the P50 tile sharpness of photos without ingest exclusions', () => {
    const photos = makeDistinctPhotos(4, BASE_TIME_MS).map((p, i) =>
      withFeatures(p, { sharpness: 100 * (i + 1), sharpnessTileMax: 100 * (i + 1) }),
    );
    const sharp = makePhoto({
      features: makeFeatures({ sharpness: 10_000, sharpnessTileMax: 10_000 }),
    });
    const data = input([...photos, sharp], {
      preExcluded: [makeExcluded(sharp.id, 'out_of_range')],
    });

    const rows = explainPlan(data, buildPlan(data));

    const p = photos[0] as PhotoItem;
    const row = rowOf(rows, p.id);
    expect(row?.terms.sharpnessNorm).toBe(0.25); // 100 / P95 400, debug only
    expect(row?.terms.subjectSharpNorm).toBe(0.5); // 100 / P50 200 (with sharp: P50 300)
    expect(row?.quality).toBe(
      qualityScore(p.features ?? makeFeatures(), 0.5, row?.terms.aesthetic ?? null),
    );
  });

  // prd 3.5, prd 3.14.1
  it('reports face terms and nulls when the photo has no faces or features', () => {
    const faces = makeFaces({ smile: 0.6, eyesOpen: 0.9, jawOpen: 0.45 });
    const withFace = makePhoto({ features: makeFeatures({ faces, aestheticPrompt: 0.7 }) });
    const bare = makePhoto({ features: null });
    const data = input([withFace, bare]);

    const rows = explainPlan(data, buildPlan(data));

    expect(rowOf(rows, withFace.id)?.terms).toMatchObject({
      face: faceTerm(faces),
      faceCount: 1,
      smile: 0.6,
      eyesOpen: 0.9,
      jawOpen: 0.45, // prd 3.16.4
      aestheticPrompt: 0.7, // prd 3.16.4
    });
    expect(rowOf(rows, bare.id)?.terms).toEqual({
      sharpnessNorm: null,
      subjectSharpNorm: null,
      exposure: null,
      colorfulness: null,
      aesthetic: null,
      aestheticRaw: null,
      aestheticPrompt: null,
      subject: null,
      sharpnessTileMax: null,
      face: null,
      zeroShot: null,
      faceCount: null,
      smile: null,
      eyesOpen: null,
      jawOpen: null,
      memberFace: null,
      strangerFace: null,
      unknownFace: null,
      facelessPeople: false,
      subjectKind: null,
      kindFactor: 1,
    });
    expect(rowOf(rows, bare.id)?.quality).toBe(0);
    expect(rows.map((r) => r.role)).toEqual(['kept', 'kept']); // < 3 photos: no carousel
  });

  // prd 3.16.3: identity vectors are biometric — never in debug rows (eval dumps)
  it('never includes face identity vectors in the rows when the features carry them', () => {
    const identity = Array.from(unitVector(7, FACE_IDENTITY_DIM));
    const faces = makeFaces({ identities: [identity] });
    const photo = makePhoto({ features: makeFeatures({ faces }) });
    const data = input([photo]);

    const json = JSON.stringify(explainPlan(data, buildPlan(data)));

    expect(json).not.toContain('identities');
  });

  // prd 3.15.3, prd 3.14.1
  it('reports the subject kind and applies its factor to the cover score', () => {
    const subject = {
      people: 0.02,
      landscape: 0.1,
      city: 0.05,
      food: 0.7,
      interior: 0.05,
      utility: 0.04,
      nightlife: 0.02,
      animal: 0.02,
    };
    const photo = makePhoto({ features: makeFeatures({ aesthetic: 6.2, subject }) });
    const data = input([photo]);

    const row = rowOf(explainPlan(data, buildPlan(data)), photo.id);

    expect(row?.terms).toMatchObject({ subjectKind: 'food', kindFactor: 0.75 });
    const base =
      COVER_WEIGHT_AESTHETIC * 0.5 +
      COVER_WEIGHT_QUALITY *
        qualityScore(photo.features!, row?.terms.subjectSharpNorm ?? null, null);
    expect(row?.cover).toBeCloseTo(base * 0.75, 10); // single scored photo → aestheticNorm 0.5
  });

  // prd 3.15.3, prd 3.14.1: explain covers equal the scores the plan selected by
  it('reports kind-weighted covers under which the summary cover is the global best', () => {
    const t = trip();
    // faces on odd items: both chapters keep ≥ 3 candidates above the P50 floor (prd 3.16.5)
    const items = t.input.items.map((i, n) =>
      i.kind === 'photo' && i.features !== null && n % 2 === 1
        ? { ...i, features: { ...i.features, faces: makeFaces() } }
        : i,
    );
    const data = { ...t.input, items };
    const plan = buildPlan(data);

    const rows = explainPlan(data, plan);

    const cover = rowOf(rows, plan.summary?.carousel.coverId);
    const pool = rows.filter((r) => r.chapterId !== null && r.role !== 'suspect');
    for (const r of pool) expect(cover?.cover ?? -1).toBeGreaterThanOrEqual(r.cover);
    expect(rows.some((r) => r.terms.subjectKind === 'people')).toBe(true);
  });

  // prd 3.15.1
  it('reports the raw aesthetic, subject scores and tile sharpness next to the used aesthetic', () => {
    const subject = {
      people: 0.7,
      landscape: 0.1,
      city: 0.05,
      food: 0.05,
      interior: 0.04,
      utility: 0.03,
      nightlife: 0.02,
      animal: 0.01,
    };
    const photo = makePhoto({
      features: makeFeatures({ aesthetic: 7.3, subject, sharpnessTileMax: 987 }),
    });
    const data = input([photo]);

    const rows = explainPlan(data, buildPlan(data));

    expect(rowOf(rows, photo.id)?.terms).toMatchObject({
      aesthetic: 0.5, // prd 3.15.4: rank norm of the only scored photo
      aestheticRaw: 7.3,
      subject,
      sharpnessTileMax: 987,
    });
  });

  // prd 3.16.1: capture time and the embedding for scene siblings and slide similarity
  it('reports the capture time and the embedding rounded to 4 decimals', () => {
    const embedding = Float32Array.from([0.123456, -0.00001, 0.98766, 0]);
    const photo = makePhoto({
      capturedAt: BASE_TIME_MS + 123,
      features: makeFeatures({ embedding }),
    });
    const bare = makePhoto({ features: null });
    const data = input([photo, bare]);

    const rows = explainPlan(data, buildPlan(data));

    expect(DEBUG_EMBEDDING_DECIMALS).toBe(4);
    expect(rowOf(rows, photo.id)?.capturedAt).toBe(BASE_TIME_MS + 123);
    expect(rowOf(rows, photo.id)?.embedding).toEqual([0.1235, 0, 0.9877, 0]);
    expect(Object.is(rowOf(rows, photo.id)?.embedding?.[1], 0)).toBe(true); // no -0 in JSON
    expect(rowOf(rows, bare.id)?.embedding).toBeNull();
    expect(rowOf(rows, bare.id)?.capturedAt).toBe(bare.capturedAt);
  });

  // prd 3.16.1
  it('keeps unit embeddings unchanged when they are exact at 4 decimals', () => {
    const photo = makePhoto({ features: makeFeatures({ embedding: unitVector(2) }) });
    const data = input([photo]);

    const row = rowOf(explainPlan(data, buildPlan(data)), photo.id);

    expect(row?.embedding).toEqual(Array.from(unitVector(2)));
  });
});

/** Identity vector along `axis` (prd 3.16.3). */
function identityOf(axis: number): number[] {
  return Array.from(unitVector(axis, FACE_IDENTITY_DIM));
}

describe('explainPlan — trip members and strangers (prd 3.16.3)', () => {
  /** 6 photos; photos 0–2 show the member (axis 1); photo 3 the member and a stranger (axis 2). */
  function memberTrip(strangerBox = { x: 0.6, y: 0.1, w: 0.15, h: 0.2 }) {
    const member = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 };
    const photos = makeDistinctPhotos(6, BASE_TIME_MS).map((p, i) => {
      if (i <= 2)
        return withFeatures(p, {
          faces: makeFaces({ boxes: [member], identities: [identityOf(1)] }),
        });
      if (i === 3) {
        const faces = makeFaces({
          boxes: [member, strangerBox],
          identities: [identityOf(1), identityOf(2)],
        });
        return withFeatures(p, { faces });
      }
      return p;
    });
    return { photos, data: input(photos) };
  }

  // prd 3.16.3: debug faces aligned with boxes, cluster ids and membership
  it('reports each face box with its cluster and membership', () => {
    const { photos, data } = memberTrip();

    const rows = explainPlan(data, buildPlan(data));

    expect(rowOf(rows, photos[3]?.id)?.faces).toEqual([
      { box: [0.1, 0.1, 0.2, 0.2], cluster: 0, member: true },
      { box: [0.6, 0.1, 0.15, 0.2], cluster: 1, member: false },
    ]);
    expect(rowOf(rows, photos[5]?.id)?.faces).toEqual([]);
  });

  // prd 3.16.3: memberFace / strangerFace in terms, 0.7 factor (stranger 0.03 ≥ 50 % of 0.04)
  it('reports member and stranger face areas and the 0.7 kind factor', () => {
    const { photos, data } = memberTrip();

    const row = rowOf(explainPlan(data, buildPlan(data)), photos[3]?.id);

    expect(row?.terms.memberFace).toBeCloseTo(0.04, 12);
    expect(row?.terms.strangerFace).toBeCloseTo(0.03, 12);
    expect(row?.terms.subjectKind).toBe('people');
    expect(row?.terms.kindFactor).toBeCloseTo(0.7, 12);
  });

  // prd 3.16.3: largest face a stranger, no member face → kind `stranger`, still an alternate
  it('reports a stranger-only photo as kind stranger with role alternate', () => {
    const { photos } = memberTrip();
    const strangerOnly = withFeatures(photos[4] as PhotoItem, {
      faces: makeFaces({ identities: [identityOf(3)] }),
    });
    const all = photos.map((p, i) => (i === 4 ? strangerOnly : p));
    const data = input(all);

    const row = rowOf(explainPlan(data, buildPlan(data)), strangerOnly.id);

    expect(row?.terms.subjectKind).toBe('stranger');
    expect(row?.role).toBe('alternate');
  });

  // prd 3.16.3: faceless people in a trip with members — other argmax label, factor 0.7
  it('reports a faceless people photo with the other argmax kind and factor 0.7', () => {
    const { photos } = memberTrip();
    const subject = {
      people: 0.6,
      landscape: 0.3,
      city: 0.1,
      food: 0,
      interior: 0,
      utility: 0,
      nightlife: 0,
      animal: 0,
    };
    const faceless = withFeatures(photos[5] as PhotoItem, { faces: null, subject });
    const data = input(photos.map((p, i) => (i === 5 ? faceless : p)));

    const row = rowOf(explainPlan(data, buildPlan(data)), faceless.id);

    expect(row?.terms).toMatchObject({
      facelessPeople: true,
      subjectKind: 'landscape',
      unknownFace: null,
    });
    expect(row?.terms.kindFactor).toBeCloseTo(0.7, 12);
  });

  // prd 3.16.3: excluded photos are not clustered
  it('reports no cluster for the faces of an excluded photo', () => {
    const { photos } = memberTrip();
    const dark = withFeatures(photos[0] as PhotoItem, { exposure: 0.05 });
    const all = photos.map((p, i) => (i === 0 ? dark : p));
    const data = input(all);

    const row = rowOf(explainPlan(data, buildPlan(data)), dark.id);

    expect(row?.role).toBe('excluded');
    expect(row?.faces).toEqual([{ box: [0.1, 0.1, 0.2, 0.2], cluster: null, member: false }]);
    expect(row?.terms.memberFace).toBeNull();
  });
});

describe('explainCarousels', () => {
  // prd 3.16.1: per-carousel slide order and membership
  // prd 3.20.8: slide colors are dumped for the before/after eval
  it('lists the summary first, then each chapter carousel in plan slide order', () => {
    const t = trip();
    const plan = buildPlan(t.input);

    const carousels = explainCarousels(plan);

    const withCarousel = plan.chapters.filter((ch) => ch.carousel !== null);
    expect(carousels).toEqual([
      {
        key: SUMMARY_KEY,
        chapterId: null,
        itemIds: plan.summary?.carousel.slides.map((s) => s.itemId),
        colors: plan.summary?.carousel.slides.map((s) => s.color),
      },
      ...withCarousel.map((ch) => ({
        key: ch.id,
        chapterId: ch.id,
        itemIds: ch.carousel?.slides.map((s) => s.itemId),
        colors: ch.carousel?.slides.map((s) => s.color),
      })),
    ]);
    expect(withCarousel.length).toBe(2);
  });

  // prd 3.16.1
  it('returns no carousels when the plan has neither summary nor chapter carousels', () => {
    const data = input(makeDistinctPhotos(2, BASE_TIME_MS));

    const carousels = explainCarousels(buildPlan(data));

    expect(carousels).toEqual([]);
  });
});
