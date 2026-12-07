import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  ANALYSIS_VERSION,
  type Chapter,
  type ItemFeatures,
  itemFeaturesSchema,
  LOOKS,
  makeMediaItemId,
  parseTripSettings,
  type Slide,
  type TripPlan,
} from '../src/index';
import { makeFeatures } from './factories';

/** `path: code` of every feature issue; empty when valid. */
function featureIssueKeys(features: ItemFeatures): string[] {
  const result = itemFeaturesSchema.safeParse(features);
  return result.success
    ? []
    : result.error.issues.map((i) => `${i.path.map(String).join('.')}: ${i.code}`);
}

describe('parseTripSettings', () => {
  // prd 2.1
  it('applies PRD defaults when only the seed is given', () => {
    const settings = parseTripSettings({ seed: 7 });

    expect(settings).toEqual({ seed: 7, carouselSize: 10, look: 'natural', dateRange: null });
  });

  // prd 2.1, prd 3.1.7
  it('accepts a wall-time date range when from < to', () => {
    const dateRange = { fromWallMs: Date.UTC(2024, 4, 1), toWallMs: Date.UTC(2024, 4, 8) - 1 };

    const settings = parseTripSettings({ seed: 1, dateRange, carouselSize: 20, look: 'film' });

    expect(settings.dateRange).toEqual(dateRange);
  });

  // prd 2.1
  it('accepts a date range when from equals to', () => {
    const dateRange = { fromWallMs: 5, toWallMs: 5 };

    expect(parseTripSettings({ seed: 1, dateRange }).dateRange).toEqual(dateRange);
  });

  // prd 2.1
  it('throws E_INTERNAL when the date range is reversed', () => {
    const dateRange = { fromWallMs: 2, toWallMs: 1 };

    expect(() => parseTripSettings({ seed: 1, dateRange })).toThrow(
      expect.objectContaining({ code: 'E_INTERNAL' }),
    );
  });

  // prd 2.1
  it.each([3, 20])('accepts carouselSize when it is the bound %i', (carouselSize) => {
    expect(parseTripSettings({ seed: 1, carouselSize }).carouselSize).toBe(carouselSize);
  });

  // prd 2.1
  it.each([2, 21, 10.5])('throws E_INTERNAL when carouselSize is %s', (carouselSize) => {
    expect(() => parseTripSettings({ seed: 1, carouselSize })).toThrow(
      expect.objectContaining({ code: 'E_INTERNAL' }),
    );
  });

  // prd 2.1: seed is a uint32
  it.each([0, 2 ** 32 - 1])('accepts the seed when it is the uint32 bound %i', (seed) => {
    expect(parseTripSettings({ seed }).seed).toBe(seed);
  });

  // prd 2.1: core always receives a concrete seed
  it('throws E_INTERNAL when the seed is missing', () => {
    expect(() => parseTripSettings({})).toThrow(expect.objectContaining({ code: 'E_INTERNAL' }));
  });

  // prd 2.1
  it('lists exactly the PRD looks when reading LOOKS', () => {
    expect(LOOKS).toEqual(['natural', 'warm', 'cinematic', 'film']);
  });
});

describe('itemFeaturesSchema', () => {
  // prd 2.2
  it('accepts factory features when they are complete', () => {
    expect(featureIssueKeys(makeFeatures())).toEqual([]);
  });

  // prd 2.2, prd 3.2.2, prd 3.2.6
  it('accepts tier-1-only features when tier-2 and model outputs are null', () => {
    const features = makeFeatures({
      embedding: null,
      aesthetic: null,
      zeroShot: null,
      subject: null,
      sharpness: null,
      sharpnessTileMax: null,
      exposure: null,
      colorfulness: null,
      faces: null,
    });

    expect(featureIssueKeys(features)).toEqual([]);
  });

  // prd 2.2
  it('rejects features when hist does not have 64 bins', () => {
    expect(featureIssueKeys(makeFeatures({ hist: new Float32Array(32) }))).toEqual([
      'hist: custom',
    ]);
  });

  // prd 2.2
  it('rejects features when the embedding is empty', () => {
    const result = itemFeaturesSchema.safeParse(makeFeatures({ embedding: new Float32Array(0) }));

    expect(result.error?.issues.map((i) => i.message)).toEqual(['embedding must not be empty']);
  });

  // prd 2.2
  it('accepts dHash when it is the largest 64-bit value', () => {
    expect(featureIssueKeys(makeFeatures({ dHash: (1n << 64n) - 1n }))).toEqual([]);
  });

  // prd 2.2
  it.each([
    [1n << 64n, 'dHash: too_big'],
    [-1n, 'dHash: too_small'],
  ])('rejects dHash when it is %s', (dHash, key) => {
    expect(featureIssueKeys(makeFeatures({ dHash }))).toEqual([key]);
  });

  // prd 2.2: 0..1 scores
  it.each(['exposure', 'colorfulness'] as const)('accepts %s when it is 0 or 1', (key) => {
    expect(featureIssueKeys(makeFeatures({ [key]: 0 }))).toEqual([]);
    expect(featureIssueKeys(makeFeatures({ [key]: 1 }))).toEqual([]);
  });

  // prd 2.2: 0..1 scores
  it.each(['exposure', 'colorfulness'] as const)('rejects %s when it is below 0', (key) => {
    expect(featureIssueKeys(makeFeatures({ [key]: -0.01 }))).toEqual([`${key}: too_small`]);
  });

  // prd 3.15.1: raw LAION aesthetic, not 0..1
  it('accepts a raw aesthetic score when it is 7.3', () => {
    expect(featureIssueKeys(makeFeatures({ aesthetic: 7.3 }))).toEqual([]);
  });

  // prd 3.15.1
  it.each([Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects aesthetic when it is %s',
    (aesthetic) => {
      expect(featureIssueKeys(makeFeatures({ aesthetic }))).toHaveLength(1);
    },
  );

  // prd 3.15.1
  it('rejects subject when a score is above 1', () => {
    const subject = { ...makeFeatures().subject, people: 1.5 } as ItemFeatures['subject'];

    expect(featureIssueKeys(makeFeatures({ subject }))).toEqual(['subject.people: too_big']);
  });

  // prd 3.15.1
  it('rejects subject when a label is missing', () => {
    const { animal: _animal, ...rest } = makeFeatures().subject ?? {};

    expect(featureIssueKeys(makeFeatures({ subject: rest as ItemFeatures['subject'] }))).toEqual([
      'subject.animal: invalid_type',
    ]);
  });

  // prd 3.15.1
  it('rejects sharpnessTileMax when it is negative', () => {
    expect(featureIssueKeys(makeFeatures({ sharpnessTileMax: -1 }))).toEqual([
      'sharpnessTileMax: too_small',
    ]);
  });

  // prd 2.2
  it('rejects a score when it is above 1', () => {
    expect(featureIssueKeys(makeFeatures({ exposure: 1.2 }))).toEqual(['exposure: too_big']);
  });

  // prd 2.2
  it('rejects faces when the box count differs from count', () => {
    const faces = { count: 2, boxes: [{ x: 0, y: 0, w: 0.1, h: 0.1 }], smile: 0.5, eyesOpen: 1 };

    expect(featureIssueKeys(makeFeatures({ faces }))).toEqual(['faces: custom']);
  });

  // prd 2.2, prd 3.15.1
  it('uses analysis version 2 since subject, raw aesthetic and sharpnessTileMax were added', () => {
    expect(ANALYSIS_VERSION).toBe(2);
  });
});

describe('makeMediaItemId', () => {
  // prd 2.2
  it('joins relativePath, size and lastModified with colons', () => {
    expect(makeMediaItemId('trip/day1/IMG_1.HEIC', 2048, 1714550400000)).toBe(
      'trip/day1/IMG_1.HEIC:2048:1714550400000',
    );
  });
});

// reels-conventions §2: core data is immutable. These checks are enforced by `pnpm typecheck`
// (tsconfig.json includes test/): expectTypeOf and @ts-expect-error fail compilation, not runtime.
describe('readonly data types', () => {
  it('infers deeply readonly plan types when derived from the schema', () => {
    expectTypeOf<TripPlan['chapters']>().toEqualTypeOf<ReadonlyArray<Chapter>>();
    expectTypeOf<Slide['color']['wbGain']>().toEqualTypeOf<readonly [number, number, number]>();
    expectTypeOf<TripPlan>().toHaveProperty('seed').toEqualTypeOf<number>();
  });

  it('rejects field assignment at compile time when a plan is typed as TripPlan', () => {
    // Never called: only the @ts-expect-error below matters (checked by typecheck).
    const mutate = (plan: TripPlan): void => {
      // @ts-expect-error fields are readonly
      plan.seed = 1;
    };

    expect(mutate).toBeTypeOf('function');
  });
});
