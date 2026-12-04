import { beforeEach, describe, expect, it } from 'vitest';

import { itemFeaturesSchema, planOverridesSchema, tripPlanSchema } from '../src/index';
import {
  BASE_TIME_MS,
  dot,
  embeddingWithCosine,
  ITEM_STEP_MS,
  makeChapter,
  makeExcluded,
  makeOverrides,
  makePhoto,
  makePlan,
  makeSummary,
  makeVideo,
  resetFactories,
  unitVector,
} from './factories';

describe('test factories', () => {
  beforeEach(() => {
    resetFactories();
  });

  it('produces a schema-valid plan when called with defaults', () => {
    expect(tripPlanSchema.safeParse(makePlan()).success).toBe(true);
  });

  it('produces a schema-valid plan when a summary, videos and exclusions are added', () => {
    const chapters = [makeChapter(1, { videoCount: 2 }), makeChapter(2, { photoCount: 5 })];
    const excluded = [makeExcluded('x1', 'near_duplicate', 'ch1-p1'), makeExcluded('x2', 'dark')];

    const plan = makePlan({ chapters, summary: makeSummary(chapters), excluded });

    expect(tripPlanSchema.safeParse(plan).success).toBe(true);
  });

  it('produces schema-valid overrides when called with defaults or edits', () => {
    const edited = makeOverrides({
      carousels: { summary: { title: 'Best of' } },
      restored: ['x1'],
    });

    expect(planOverridesSchema.safeParse(makeOverrides()).success).toBe(true);
    expect(planOverridesSchema.safeParse(edited).success).toBe(true);
  });

  it('produces deterministic, chronological identities when reset', () => {
    const items = [makePhoto(), makeVideo()].map((i) => [i.id, i.kind, i.capturedAt]);

    expect(items).toEqual([
      [`trip/IMG_0001.jpg:3000001:${BASE_TIME_MS}`, 'photo', BASE_TIME_MS],
      [
        `trip/VID_0002.mp4:30000002:${BASE_TIME_MS + ITEM_STEP_MS}`,
        'video',
        BASE_TIME_MS + ITEM_STEP_MS,
      ],
    ]);
  });

  // prd 2.2: id = relativePath:size:lastModified
  it('derives id and fileName from the overridden path, size and lastModified', () => {
    const photo = makePhoto({ relativePath: 'a/b/X.heic', sizeBytes: 7 }, { lastModifiedMs: 99 });

    expect([photo.id, photo.fileName]).toEqual(['a/b/X.heic:7:99', 'X.heic']);
  });

  // prd 2.2
  it('derives the video id from the overridden capturedAt when lastModified is not given', () => {
    const video = makeVideo({ relativePath: 'V.mov', sizeBytes: 5, capturedAt: 1000 });

    expect([video.id, video.fileName]).toEqual(['V.mov:5:1000', 'V.mov']);
  });

  it('keeps an explicitly overridden id when one is given', () => {
    expect(makePhoto({ id: 'custom', relativePath: 'z.jpg' }).id).toBe('custom');
  });

  it('produces schema-valid features for photos and videos', () => {
    expect(itemFeaturesSchema.safeParse(makePhoto().features).success).toBe(true);
    expect(itemFeaturesSchema.safeParse(makeVideo().features).success).toBe(true);
  });

  it.each([0.93, 0.5, 0, -0.4, 1, -1])(
    'builds a unit embedding with cosine %s to the base when the cosine is in range',
    (cosine) => {
      const base = embeddingWithCosine(unitVector(0), 0.3, 2);

      const v = embeddingWithCosine(base, cosine);

      expect(dot(v, v)).toBeCloseTo(1, 5);
      expect(dot(v, base)).toBeCloseTo(cosine, 5);
    },
  );

  it.each([1.01, -1.5, Number.NaN])('throws when the cosine is %s', (cosine) => {
    expect(() => embeddingWithCosine(unitVector(0), cosine)).toThrow(/cosine must be in/);
  });

  it('builds different vectors when seedAxis differs', () => {
    const base = unitVector(0);

    expect(embeddingWithCosine(base, 0.9, 1)).not.toEqual(embeddingWithCosine(base, 0.9, 2));
  });
});
