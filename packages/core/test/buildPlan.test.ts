// eslint-disable-next-line no-restricted-imports -- micro-benchmark clock
import { performance } from 'node:perf_hooks';

import { beforeEach, describe, expect, it } from 'vitest';

import {
  applyOverrides,
  publicationOrder,
  buildPlan,
  type BuildPlanInput,
  type Chapter,
  FACE_IDENTITY_DIM,
  HIST_BINS,
  type MediaItem,
  mulberry32,
  type PhotoItem,
  type SubjectKind,
  SUBJECT_LABELS,
  type SubjectScores,
  tripPlanSchema,
  type TripPlan,
} from '../src/index';
import refs from '../src/quality/sceneReferences.json';
import { isWasteScene, snapshotFactor } from '../src/quality/wasteScene';
import {
  BASE_TIME_MS,
  embeddingWithCosine,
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

function slideIds(chapter: Chapter | undefined): string[] {
  return chapter?.carousel?.slides.map((s) => s.itemId) ?? [];
}

function chapterOf(plan: TripPlan, itemId: string): Chapter | undefined {
  return plan.chapters.find((c) => c.itemIds.includes(itemId));
}

/** Two days of 6 distinct photos each: two chapters with carousels (prd 3.6). */
function twoDays(): [PhotoItem[], PhotoItem[]] {
  return [makeDistinctPhotos(6, BASE_TIME_MS), makeDistinctPhotos(6, BASE_TIME_MS + DAY_MS, {}, 6)];
}

/** Equal raw aesthetic: equal cover scores, so every candidate passes the floors (prd 3.16.5). */
function flat(photos: ReadonlyArray<PhotoItem>): PhotoItem[] {
  return photos.map((p) => withFeatures(p, { aesthetic: 5 }));
}

beforeEach(() => {
  resetFactories();
});

describe('buildPlan — plan structure', () => {
  // prd 2.3, prd 3.6, prd 3.7, prd 3.7b
  it('builds a schema-valid plan with chapter carousels and a summary', () => {
    const [day1, day2] = twoDays();
    const video = makeVideo({ capturedAt: BASE_TIME_MS + 2 * 60_000 + 30_000 });

    const plan = buildPlan(input([...day1, video, ...day2]));

    expect(tripPlanSchema.safeParse(plan).success).toBe(true);
    expect(plan.chapters).toHaveLength(2);
    expect(plan.chapters.map((c) => c.carousel?.slides.length)).toEqual([3, 3]);
    expect(plan.chapters[0]?.videoIds).toEqual([video.id]);
    expect(plan.summary?.carousel.slides).toHaveLength(3);
    expect(plan.summary?.title).toBe('Итоги поездки · 1–2 мая'); // prd 3.7b.8 without places
  });

  // prd 3.7.2, prd 3.16.6
  it('puts the best cover first and the strongest remaining slide second', () => {
    const photos = makeDistinctPhotos(6, BASE_TIME_MS).map((p, i) =>
      withFeatures(p, { aesthetic: i === 4 ? 6.8 : i === 2 ? 6.7 : 5 }),
    );

    const slides = slideIds(buildPlan(input(photos)).chapters[0]);

    expect(slides).toHaveLength(3);
    expect(slides[0]).toBe(photos[4]?.id);
    expect(slides[1]).toBe(photos[2]?.id);
  });

  // prd 3.16.6: candidates carry the colour histogram for colorFlow
  it('orders slides 3…N by the colour flow of their histograms', () => {
    const bin = (b: number) => {
      const h = new Float32Array(HIST_BINS);
      h[b] = 1;
      return h;
    };
    const hists = [bin(0), bin(5), bin(63), bin(5)];
    const photos = flat(makeDistinctPhotos(4, BASE_TIME_MS)).map((p, i) =>
      withFeatures(p, { hist: hists[i] as Float32Array }),
    );

    const plan = buildPlan(
      input(photos, { settings: { carouselSize: 4, look: 'natural', seed: 7 } }),
    );

    // equal strengths: cover p0, slot 2 p1 (earliest); p3 shares p1's colours → slot 3
    expect(slideIds(plan.chapters[0])).toEqual([0, 1, 3, 2].map((i) => photos[i]?.id));
  });

  // prd 3.6.5, prd 3.7b.1
  it('gives no carousel to a chapter with fewer than 3 photos and then no summary', () => {
    const plan = buildPlan(
      input([
        ...makeDistinctPhotos(6, BASE_TIME_MS),
        ...makeDistinctPhotos(2, BASE_TIME_MS + DAY_MS),
      ]),
    );

    expect(plan.chapters[1]?.carousel).toBeNull();
    expect(plan.chapters[1]?.alternates).toEqual([]);
    expect(plan.summary).toBeNull();
  });

  // prd 3.7b.1
  it('returns summary = null when only one chapter has a carousel', () => {
    const plan = buildPlan(
      input([
        ...makeDistinctPhotos(6, BASE_TIME_MS),
        ...makeDistinctPhotos(2, BASE_TIME_MS + DAY_MS),
      ]),
    );

    expect(plan.chapters.filter((c) => c.carousel !== null)).toHaveLength(1);
    expect(plan.summary).toBeNull();
  });

  // prd 3.7.5
  it('lists non-slide photos as alternates by quality desc', () => {
    // equal aesthetic (prd 3.15.4 rank ties) so quality rises with colorfulness, i.e. with i
    const photos = makeDistinctPhotos(6, BASE_TIME_MS).map((p, i) =>
      withFeatures(p, { colorfulness: i / 10, aesthetic: 5 }),
    );

    const chapter = buildPlan(input(photos)).chapters[0];

    expect(chapter?.alternates).toHaveLength(3);
    const quality = chapter?.alternates.map((id) => photos.findIndex((p) => p.id === id)) ?? [];
    expect(quality).toEqual([...quality].sort((a, b) => b - a));
  });

  // prd 2.3, prd 3.1
  it('copies ingest exclusions first and echoes undated ids once', () => {
    const photos = makeDistinctPhotos(3, BASE_TIME_MS);
    const pre = [
      makeExcluded('gone', 'exact_duplicate', photos[0]?.id),
      makeExcluded('far', 'out_of_range'),
    ];

    const plan = buildPlan(input(photos, { preExcluded: pre, undated: ['far', 'far'] }));

    expect(plan.excluded).toEqual(pre);
    expect(plan.undated).toEqual(['far']);
  });
});

/**
 * Days 1–2: 6 distinct photos each (raw aesthetic 6.6 … 6.4); day 3: `strong` photos above every
 * other (raw 7.0) and `weak` ones below (raw 3.0). Embeddings are distinct across days.
 */
function floorTrip(strong: number, weak: number): PhotoItem[] {
  const [day1, day2] = twoDays();
  const day3 = makeDistinctPhotos(strong + weak, BASE_TIME_MS + 2 * DAY_MS, {}, 12).map((p, i) =>
    withFeatures(p, { aesthetic: i < strong ? 7 : 3 }),
  );
  return [...day1, ...day2, ...day3];
}

describe('buildPlan — quality floor (prd 3.16.5)', () => {
  // prd 3.16.5: F_chapter = P50 over all 15 candidates = the third-best of days 1–2
  it('keeps below-floor photos out of the chapter slides', () => {
    const photos = floorTrip(2, 1);

    const plan = buildPlan(
      input(photos, { settings: { carouselSize: 6, look: 'natural', seed: 7 } }),
    );

    for (const day of [0, 1]) {
      const slides = slideIds(plan.chapters[day]);
      expect(slides).toHaveLength(4); // carouselSize 6 is a maximum
      for (const id of slides) expect(photos.findIndex((p) => p.id === id) % 6).toBeLessThan(4);
    }
  });

  // prd 3.16.5, prd 3.7.5
  it('retains three viable photos in a small chapter', () => {
    const photos = floorTrip(2, 1);
    const day3 = photos.slice(12);

    const plan = buildPlan(input(photos));

    const chapter = chapterOf(plan, day3[0]?.id ?? '');
    expect([...slideIds(chapter)].sort()).toEqual(sortedIds(day3));
    expect(plan.excluded).toEqual([]);
  });

  // prd 3.16.5, prd 3.7b.1: chapter carousels counted after the floor
  it('builds the summary when 3 chapter carousels survive the floor', () => {
    const plan = buildPlan(input(floorTrip(2, 1)));

    expect(plan.chapters.filter((c) => c.carousel !== null)).toHaveLength(3);
    expect(plan.summary?.carousel.slides).toHaveLength(3);
  });

  // prd 3.16.5, prd 3.18.2, prd 3.7b.1: day 2 (4 candidates) keeps only 2 at its own P50
  it('keeps a second chapter with four candidates and builds a summary', () => {
    const [day1] = twoDays();
    const day2 = makeDistinctPhotos(4, BASE_TIME_MS + DAY_MS, {}, 6).map((p, i) =>
      withFeatures(p, { aesthetic: 3 - 0.1 * i }),
    );

    const plan = buildPlan(input([...day1, ...day2]));

    expect(plan.chapters.map((c) => c.carousel !== null)).toEqual([true, true]);
    expect(plan.summary).not.toBeNull();
  });

  // prd 3.16.5: F_summary = P90; only 2 photos reach it → the top 3 by strength
  it('builds the summary from the top 3 when fewer than 3 photos reach F_summary', () => {
    const photos = floorTrip(2, 1);
    const [day1, day3] = [photos.slice(0, 6), photos.slice(12)];

    const plan = buildPlan(
      input(photos, { settings: { carouselSize: 10, look: 'natural', seed: 7 } }),
    );

    const summary = plan.summary?.carousel.slides.map((s) => s.itemId) ?? [];
    expect([...summary].sort()).toEqual([day3[0]?.id, day3[1]?.id, day1[0]?.id].sort());
  });

  // prd 3.16.5: the floors do not depend on carouselSize
  it('keeps the same chapter carousels eligible for every carouselSize', () => {
    const photos = floorTrip(2, 1);
    const carousels = (carouselSize: number) =>
      buildPlan(
        input(photos, { settings: { carouselSize, look: 'natural', seed: 7 } }),
      ).chapters.map((c) => c.carousel !== null);

    expect(carousels(3)).toEqual([true, true, true]);
    expect(carousels(20)).toEqual([true, true, true]);
  });
});

/**
 * Day 1 (weak): 6 distinct photos, raw aesthetic 3.5 … 3.0 — all below the trip P50. Day 2
 * (strong): 4 photos at raw 7.3 … 7.0 and 2 at 2.1 … 2.0. Trip P50 (12 candidates, rank 6) =
 * the weakest strong photo (7.0); day 2's own P50 (rank 3 of 6) = 7.1, day 1's = 3.3.
 */
function perChapterFloorTrip(): [PhotoItem[], PhotoItem[]] {
  const weak = makeDistinctPhotos(6, BASE_TIME_MS).map((p, i) =>
    withFeatures(p, { aesthetic: 3.5 - 0.1 * i }),
  );
  const raw = [7.3, 7.2, 7.1, 7, 2.1, 2];
  const strong = makeDistinctPhotos(6, BASE_TIME_MS + DAY_MS, {}, 6).map((p, i) =>
    withFeatures(p, { aesthetic: raw[i] ?? 0 }),
  );
  return [weak, strong];
}

function sortedIds(photos: ReadonlyArray<PhotoItem>): string[] {
  return photos.map((p) => p.id).sort();
}

describe('buildPlan — per-chapter quality floor (prd 3.18.2)', () => {
  const settings = { carouselSize: 10, look: 'natural', seed: 7 } as const;

  // prd 3.18.2: F_chapter(weak) = min(F_trip, P50(weak)) = P50(weak) → its upper half
  it('gives a weak chapter with 6 candidates a carousel of its top four', () => {
    const [weak, strong] = perChapterFloorTrip();

    const plan = buildPlan(input([...weak, ...strong], { settings }));

    const slides = slideIds(chapterOf(plan, weak[0]?.id ?? ''));
    expect([...slides].sort()).toEqual(sortedIds(weak.slice(0, 4)));
  });

  // prd 3.18.2: F_chapter(strong) = min(F_trip, P50(strong)) = F_trip → 4 slides, not 3
  it('cuts a strong chapter at the trip P50 rather than at its own P50', () => {
    const [weak, strong] = perChapterFloorTrip();

    const plan = buildPlan(input([...weak, ...strong], { settings }));

    const slides = slideIds(chapterOf(plan, strong[0]?.id ?? ''));
    expect([...slides].sort()).toEqual(sortedIds(strong.slice(0, 4)));
  });

  // prd 3.18.2, prd 3.16.5: F_summary stays the trip P90 (7.2) → 2 reach it → the top 3
  it('keeps the summary floor at the trip P90', () => {
    const [weak, strong] = perChapterFloorTrip();

    const plan = buildPlan(input([...weak, ...strong], { settings }));

    const summary = plan.summary?.carousel.slides.map((s) => s.itemId) ?? [];
    expect([...summary].sort()).toEqual(sortedIds(strong.slice(0, 3)));
  });
});

describe('buildPlan — junk, duplicates and suspects', () => {
  // prd 3.3.4
  it('excludes a dark photo with its reason', () => {
    const photos = makeDistinctPhotos(4, BASE_TIME_MS);
    const dark = withFeatures(photos[1] as PhotoItem, { exposure: 0.12 });

    const plan = buildPlan(input([photos[0], dark, photos[2], photos[3]] as PhotoItem[]));

    expect(plan.excluded).toEqual([{ itemId: dark.id, reason: 'dark' }]);
    expect(chapterOf(plan, dark.id)).toBeUndefined();
  });

  // prd 3.16.2, prd 3.7.5
  it('offers a near-identical photo minutes after a slide as an alternate, not a slide', () => {
    const photos = flat(makeDistinctPhotos(6, BASE_TIME_MS));
    const first = photos[0] as PhotoItem;
    // 3 min after the cover: outside the 60 s near-dup window (prd 3.4.1), cosine 0.9 < 0.93
    const similar = withFeatures(photos[3] as PhotoItem, {
      embedding: embeddingWithCosine(first.features?.embedding ?? new Float32Array(8), 0.9, 7),
    });
    const items = [...photos.slice(0, 3), similar, ...photos.slice(4)];

    const plan = buildPlan(
      input(items, { settings: { carouselSize: 6, look: 'natural', seed: 7 } }),
    );

    expect(plan.excluded).toEqual([]);
    expect(slideIds(plan.chapters[0])).toHaveLength(5);
    expect(slideIds(plan.chapters[0])).not.toContain(similar.id);
    expect(plan.chapters[0]?.alternates).toEqual([similar.id]);
  });

  // prd 3.4.4, prd 3.7.5
  it('excludes a near-duplicate and offers it as an alternate of its chapter', () => {
    const photos = makeDistinctPhotos(6, BASE_TIME_MS);
    const [first, second] = photos as [PhotoItem, PhotoItem];
    const copy = withFeatures(second, {
      embedding: first.features?.embedding ?? null,
      aesthetic: 3.4,
    });

    const plan = buildPlan(input([first, copy, ...photos.slice(2)]));

    expect(plan.excluded).toEqual([
      { itemId: copy.id, reason: 'near_duplicate', duplicateOf: first.id },
    ]);
    expect(plan.chapters[0]?.alternates).toContain(copy.id);
  });

  // prd 3.3.6, prd 3.7.0
  it('keeps a document suspect out of slides and alternates', () => {
    const photos = makeDistinctPhotos(5, BASE_TIME_MS);
    const suspect = withFeatures(photos[0] as PhotoItem, {
      zeroShot: { travel: 0.2, screenshot: 0.05, document: 0.7, accidental: 0.05 },
    });

    const plan = buildPlan(
      input([suspect, ...photos.slice(1)], {
        settings: { carouselSize: 10, look: 'natural', seed: 1 },
      }),
    );

    expect(plan.suspects).toEqual([{ itemId: suspect.id, reason: 'document' }]);
    expect(plan.chapters[0]?.itemIds).toContain(suspect.id);
    expect(slideIds(plan.chapters[0])).not.toContain(suspect.id);
    expect(plan.chapters[0]?.alternates).not.toContain(suspect.id);
    expect(plan.summary).toBeNull();
  });

  // prd 3.11.6
  it('makes a cleared suspect a regular candidate', () => {
    const photos = makeDistinctPhotos(6, BASE_TIME_MS); // top 3 pass the P50 floor (prd 3.16.5)
    const suspect = withFeatures(photos[0] as PhotoItem, {
      zeroShot: { travel: 0.2, screenshot: 0.05, document: 0.7, accidental: 0.05 },
    });
    const overrides = makeOverrides({ clearedSuspects: [suspect.id] });

    const plan = buildPlan(input([suspect, ...photos.slice(1)], { overrides }));

    expect(plan.suspects).toEqual([]);
    expect(slideIds(plan.chapters[0])).toContain(suspect.id);
  });

  // prd 2.3, prd 3.11.6
  it('excludes a confirmed suspect as document', () => {
    const photos = makeDistinctPhotos(4, BASE_TIME_MS);
    const suspect = withFeatures(photos[0] as PhotoItem, {
      zeroShot: { travel: 0.2, screenshot: 0.05, document: 0.7, accidental: 0.05 },
    });
    const overrides = makeOverrides({ confirmedSuspects: [suspect.id] });

    const plan = buildPlan(input([suspect, ...photos.slice(1)], { overrides }));

    expect(plan.excluded).toEqual([{ itemId: suspect.id, reason: 'document' }]);
    expect(plan.suspects).toEqual([]);
  });
});

describe('buildPlan — restore', () => {
  const settings = { carouselSize: 10, look: 'natural', seed: 1 } as const;

  // prd 3.11.3
  it('keeps a restored blurry photo in its chapter alternates, not in the slides', () => {
    const photos = flat(makeDistinctPhotos(5, BASE_TIME_MS));
    const blurry = withFeatures(photos[2] as PhotoItem, { sharpness: 1, sharpnessTileMax: 1 });
    const items = [photos[0], photos[1], blurry, photos[3], photos[4]] as PhotoItem[];

    const before = buildPlan(input(items, { settings }));
    const after = buildPlan(
      input(items, { settings, overrides: makeOverrides({ restored: [blurry.id] }) }),
    );

    expect(before.excluded).toEqual([{ itemId: blurry.id, reason: 'blurry' }]);
    expect(after.excluded).toEqual([]);
    expect(after.chapters[0]?.alternates).toEqual([blurry.id]);
    expect(slideIds(after.chapters[0])).not.toContain(blurry.id);
  });

  // prd 3.11.3
  it('keeps a restored near-duplicate as a kept alternate', () => {
    const photos = flat(makeDistinctPhotos(4, BASE_TIME_MS));
    const [first, second] = photos as [PhotoItem, PhotoItem];
    const copy = withFeatures(second, {
      embedding: first.features?.embedding ?? null,
      aesthetic: 3.4,
    });
    const overrides = makeOverrides({ restored: [copy.id] });

    const plan = buildPlan(input([first, copy, ...photos.slice(2)], { settings, overrides }));

    expect(plan.excluded).toEqual([]);
    expect(plan.chapters[0]?.itemIds).toContain(copy.id);
    expect(plan.chapters[0]?.alternates).toEqual([copy.id]);
  });

  // prd 3.11.3 (T18 decision: ingest exclusions are not restorable)
  it('ignores a restore of an ingest exclusion', () => {
    const photos = makeDistinctPhotos(3, BASE_TIME_MS);
    const pre = [makeExcluded('copy', 'exact_duplicate', photos[0]?.id)];

    const plan = buildPlan(
      input(photos, { preExcluded: pre, overrides: makeOverrides({ restored: ['copy'] }) }),
    );

    expect(plan.excluded).toEqual(pre);
  });
});

/** Subject scores dominated by `label` (prd 3.15.1). */
function subjectOf(label: SubjectKind): SubjectScores {
  return Object.fromEntries(
    SUBJECT_LABELS.map((l) => [l, l === label ? 0.72 : 0.04]),
  ) as unknown as SubjectScores;
}

/**
 * Two days: each day 4 strong food photos and 5 weaker landscapes (prd 3.15.3). Landscapes are
 * the majority, so they pass the P50 floor too (prd 3.16.5) and the food cap has to bind.
 */
function foodTrip(): PhotoItem[] {
  return [0, 1].flatMap((day) =>
    makeDistinctPhotos(9, BASE_TIME_MS + day * DAY_MS, {}, day * 9).map((p, i) =>
      withFeatures(p, {
        subject: subjectOf(i < 4 ? 'food' : 'landscape'),
        aesthetic: i < 4 ? 6.6 : 5,
        exposure: i < 4 ? 1 : 0.6,
      }),
    ),
  );
}

function kindsOf(ids: ReadonlyArray<string>, photos: ReadonlyArray<PhotoItem>): string[] {
  return ids.map((id) => {
    const s = photos.find((p) => p.id === id)?.features?.subject;
    return s !== undefined && s !== null && s.food > 0.5 ? 'food' : 'other';
  });
}

describe('buildPlan — subject kinds (prd 3.15.3)', () => {
  const settings = { carouselSize: 4, look: 'natural', seed: 5 } as const;

  // prd 3.15.3: chapter food cap ceil(4/4) = 1 (summary caps: carousel.test.ts)
  it('caps food slides in chapter carousels', () => {
    const photos = foodTrip();

    const plan = buildPlan(input(photos, { settings }));

    for (const ch of plan.chapters) {
      expect(slideIds(ch)).toHaveLength(4);
      expect(kindsOf(slideIds(ch), photos).filter((k) => k === 'food').length).toBeLessThanOrEqual(
        1,
      );
    }
  });

  // prd 2.1, prd 3.15.3
  it('returns an identical plan for the same input with subject kinds', () => {
    const photos = foodTrip();

    expect(JSON.stringify(buildPlan(input(photos, { settings })))).toBe(
      JSON.stringify(buildPlan(input(photos, { settings }))),
    );
  });
});

/** One 9 % face whose identity is the unit vector along `axis`, or `null` (prd 3.16.3). */
function faceOf(axis: number | null) {
  return makeFaces({
    boxes: [{ x: 0.3, y: 0.2, w: 0.3, h: 0.3 }],
    identities: [axis === null ? null : Array.from(unitVector(axis, FACE_IDENTITY_DIM))],
  });
}

/**
 * Two days of 6 distinct photos; day 1: photos 1–3 show the trip member (identity axis 1, 3
 * photos), photo 0 — the best cover — only a one-off face (axis 2 or `null` identity).
 */
function strangerTrip(strangerAxis: number | null): [PhotoItem[], PhotoItem[]] {
  const [day1, day2] = twoDays();
  const faces = (i: number) => (i === 0 ? faceOf(strangerAxis) : i <= 3 ? faceOf(1) : null);
  return [day1.map((p, i) => withFeatures(p, { faces: faces(i) })), day2];
}

describe('buildPlan — trip members and strangers (prd 3.16.3)', () => {
  // prd 3.16.3: a stranger photo is no carousel candidate but stays an alternate
  it('keeps a stranger photo out of the slides and lists it among the alternates', () => {
    const [day1, day2] = strangerTrip(2);
    const stranger = day1[0]?.id ?? '';

    const plan = buildPlan(input([...day1, ...day2]));

    expect(slideIds(plan.chapters[0])).not.toContain(stranger);
    expect(plan.chapters[0]?.alternates).toContain(stranger);
    expect(plan.summary?.carousel.slides.map((s) => s.itemId)).not.toContain(stranger);
    expect(plan.summary?.alternates).toContain(stranger);
    expect(plan.excluded.map((e) => e.itemId)).not.toContain(stranger);
  });

  // prd 3.16.3 per-photo fallback: no identity on the photo → prd 3.15.3 face rule
  it('keeps the best photo as the cover when its face has no identity', () => {
    const [day1, day2] = strangerTrip(null);

    const plan = buildPlan(input([...day1, ...day2]));

    expect(plan.chapters[0]?.carousel?.coverId).toBe(day1[0]?.id);
  });

  // prd 3.16.3: all candidates `stranger` → no carousel, the chapter still lists its alternates
  it('lists every photo of an all-stranger chapter as an alternate and builds no carousel', () => {
    const [day1, day2] = twoDays();
    const strangers = day1.map((p, i) => withFeatures(p, { faces: faceOf(10 + i) }));
    const members = day2.map((p, i) => withFeatures(p, { faces: i <= 2 ? faceOf(1) : null }));

    const plan = buildPlan(input([...strangers, ...members]));

    const chapter = chapterOf(plan, strangers[0]?.id ?? '');
    expect(chapter?.carousel).toBeNull();
    expect([...(chapter?.alternates ?? [])].sort()).toEqual(strangers.map((p) => p.id).sort());
    expect(plan.excluded).toEqual([]);
  });

  // prd 3.16.3: no members → no strangers; a one-off face counts like an unidentified face
  it('keeps a one-off face photo as the cover when the trip has no members', () => {
    const [day1, day2] = twoDays();
    const withFace = day1.map((p, i) => (i === 0 ? withFeatures(p, { faces: faceOf(2) }) : p));

    const plan = buildPlan(input([...withFace, ...day2]));

    expect(plan.chapters[0]?.carousel?.coverId).toBe(day1[0]?.id);
  });
});

describe('buildPlan — determinism', () => {
  /** 8 photos with equal scores and orthogonal embeddings: MMR picks are pure ties. */
  function tiedPhotos(): PhotoItem[] {
    return makeDistinctPhotos(8, BASE_TIME_MS).map((p) => withFeatures(p, { aesthetic: 5 }));
  }

  // prd 2.1
  it('returns an identical plan for the same input and seed', () => {
    const photos = tiedPhotos();

    expect(JSON.stringify(buildPlan(input(photos)))).toBe(JSON.stringify(buildPlan(input(photos))));
  });

  // prd 2.1
  it('breaks exact MMR ties differently for different seeds', () => {
    const photos = tiedPhotos();

    const selections = new Set(
      Array.from({ length: 10 }, (_, seed) =>
        slideIds(
          buildPlan(input(photos, { settings: { carouselSize: 3, look: 'natural', seed } }))
            .chapters[0],
        ).join(),
      ),
    );

    expect(selections.size).toBeGreaterThan(1);
  });
});

describe('buildPlan — performance', () => {
  const ITEMS = 3000;
  const DIM = 512;

  function bigTrip(): MediaItem[] {
    const rng = mulberry32(99);
    return Array.from({ length: ITEMS }, (_, i) => {
      const v = Float32Array.from({ length: DIM }, () => rng() - 0.5);
      const norm = Math.hypot(...v);
      return makePhoto({
        capturedAt: BASE_TIME_MS + i * 3 * 60_000,
        gps: { lat: 40 + Math.floor(i / 300), lon: 28 },
        features: makeFeatures({
          dHash: (BigInt(Math.floor(rng() * 2 ** 32)) << 32n) | BigInt(Math.floor(rng() * 2 ** 32)),
          embedding: v.map((x) => x / norm),
          aesthetic: 3 + 4 * rng(),
          sharpness: 50 + rng() * 100,
        }),
      });
    });
  }

  // prd §5 (plan build from cached features), prd 3.9.4
  it('builds a 3000-item plan in under 2 s', () => {
    const items = bigTrip();
    buildPlan(input(items)); // warm-up (JIT)

    const start = performance.now();
    const plan = buildPlan(
      input(items, { settings: { carouselSize: 20, look: 'natural', seed: 3 } }),
    );
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(2000);
    expect(plan.chapters.length).toBeGreaterThanOrEqual(10);
    expect(plan.summary?.carousel.slides).toHaveLength(20);
  });
});

describe('waste scene selection', () => {
  it('keeps a high scoring dump available as an alternate only', () => {
    const [first, ...rest] = makeDistinctPhotos(8, BASE_TIME_MS);
    const dump = withFeatures(first!, {
      embedding: Float32Array.from(refs.trash),
      aesthetic: 10,
      faces: null,
      subject: null,
    });
    const plan = buildPlan(input([dump, ...rest]));
    const ch = chapterOf(plan, dump.id);
    expect(ch?.alternates).toContain(dump.id);
    expect(slideIds(ch)).not.toContain(dump.id);
  });
  it('protects travel references and missing embeddings', () => {
    expect(isWasteScene(Float32Array.from(refs.debris))).toBe(true);
    for (const ref of [refs.heritage, refs.street, refs.nature, refs.travel, [1]])
      expect(isWasteScene(Float32Array.from(ref))).toBe(false);
    expect(isWasteScene(null)).toBe(false);
  });
});

it('penalizes informational snapshots but protects scenic signage', () => {
  for (const ref of [refs.sign, refs.windshield]) {
    const v = Float32Array.from(ref);
    expect(snapshotFactor(v, null)).toBeCloseTo(0.4);
    expect(snapshotFactor(v, 1)).toBeCloseTo(0.7);
  }
  for (const ref of [refs.neon, refs.character, refs.art, refs.street])
    expect(snapshotFactor(Float32Array.from(ref), 0)).toBe(1);
  expect(snapshotFactor(null, null)).toBe(1);
});

it('isolates distant trips, balances the combined summary and scopes edits', () => {
  const a = twoDays().flat();
  const b = twoDays()
    .flat()
    .map((p) => ({ ...p, capturedAt: p.capturedAt + 280 * DAY_MS }));
  const items = [...a, ...b];
  const plan = buildPlan(input(items));
  expect(plan.trips).toHaveLength(2);
  const [first, second] = plan.trips!;
  expect(first!.summary!.carousel).toEqual(buildPlan(input(a)).summary!.carousel);
  expect(second!.summary!.carousel).toEqual(buildPlan(input(b)).summary!.carousel);
  const ids = new Set(a.map((p) => p.id));
  expect(plan.summary!.carousel.slides.map((s) => ids.has(s.itemId))).toEqual([true, false, true]);
  const key = first!.key;
  const other = second!.summary!.carousel.coverId;
  const edits = makeOverrides({ carousels: { [key]: { title: 'Local', added: [other] } } });
  const effective = applyOverrides(plan, edits, items).plan;
  expect(effective.trips![0]!.summary!.title).toBe('Local');
  expect(effective.trips![0]!.summary!.carousel.slides.every((s) => ids.has(s.itemId))).toBe(true);
  expect(effective.trips![1]).toEqual(second);
  expect(effective.summary).toEqual(plan.summary);
  expect(publicationOrder(plan, edits, (c) => c.dateFrom).map((e) => e.key)).toEqual([
    'summary',
    key,
    ...first!.chapterIds,
    second!.key,
    ...second!.chapterIds,
  ]);
});
