import { beforeEach, describe, expect, it } from 'vitest';

import {
  buildPlan,
  type BuildPlanInput,
  type DebugRow,
  explainPlan,
  faceTerm,
  type MediaItem,
  type PhotoItem,
  qualityScore,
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
 * photo, a document suspect, an ingest-excluded copy, an undated photo and a video.
 */
function trip() {
  const day1 = makeDistinctPhotos(6, BASE_TIME_MS);
  const day2 = makeDistinctPhotos(6, BASE_TIME_MS + DAY_MS);
  const [first, second] = day1 as [PhotoItem, PhotoItem];
  day1[1] = withFeatures(second, { embedding: first.features?.embedding ?? null, aesthetic: 0.1 });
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

  // prd 3.7.2, prd 3.14.1
  it('reports cover as 0.6·aesthetic + 0.4·quality, and quality alone without aesthetic', () => {
    const [a, b] = makeDistinctPhotos(2, BASE_TIME_MS) as [PhotoItem, PhotoItem];
    const data = input([withFeatures(a, { aesthetic: 0.8 }), withFeatures(b, { aesthetic: null })]);

    const rows = explainPlan(data, buildPlan(data));

    const ra = rowOf(rows, a.id);
    const rb = rowOf(rows, b.id);
    expect(ra?.terms.aesthetic).toBe(0.8);
    expect(ra?.cover).toBeCloseTo(0.6 * 0.8 + 0.4 * (ra?.quality ?? NaN), 10);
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

  // prd 3.3 (P95 over the analysed set), prd 3.5
  it('computes quality against the P95 of photos without ingest exclusions', () => {
    const photos = makeDistinctPhotos(4, BASE_TIME_MS).map((p, i) =>
      withFeatures(p, { sharpness: 100 * (i + 1) }),
    );
    const sharp = makePhoto({ features: makeFeatures({ sharpness: 10_000 }) });
    const data = input([...photos, sharp], {
      preExcluded: [makeExcluded(sharp.id, 'out_of_range')],
    });

    const rows = explainPlan(data, buildPlan(data));

    const p = photos[1] as PhotoItem;
    const row = rowOf(rows, p.id);
    expect(row?.terms.sharpnessNorm).toBe(0.5); // 200 / P95 400
    expect(row?.quality).toBe(qualityScore(p.features ?? makeFeatures(), 0.5));
  });

  // prd 3.5, prd 3.14.1
  it('reports face terms and nulls when the photo has no faces or features', () => {
    const faces = makeFaces({ smile: 0.6, eyesOpen: 0.9 });
    const withFace = makePhoto({ features: makeFeatures({ faces }) });
    const bare = makePhoto({ features: null });
    const data = input([withFace, bare]);

    const rows = explainPlan(data, buildPlan(data));

    expect(rowOf(rows, withFace.id)?.terms).toMatchObject({
      face: faceTerm(faces),
      faceCount: 1,
      smile: 0.6,
      eyesOpen: 0.9,
    });
    expect(rowOf(rows, bare.id)?.terms).toEqual({
      sharpnessNorm: null,
      exposure: null,
      colorfulness: null,
      aesthetic: null,
      face: null,
      zeroShot: null,
      faceCount: null,
      smile: null,
      eyesOpen: null,
    });
    expect(rowOf(rows, bare.id)?.quality).toBe(0);
    expect(rows.map((r) => r.role)).toEqual(['kept', 'kept']); // < 3 photos: no carousel
  });
});
