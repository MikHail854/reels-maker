import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  ANALYSIS_VERSION,
  type Chapter,
  FACE_IDENTITY_DIM,
  type ItemFeatures,
  itemFeaturesSchema,
  LOOKS,
  makeMediaItemId,
  parseTripSettings,
  type Slide,
  TONE_HIST_BINS,
  type TripPlan,
} from '../src/index';
import { makeFaces, makeFeatures, makeTone, unitVector } from './factories';

/** `path: code` of every feature issue; empty when valid. */
function featureIssueKeys(features: ItemFeatures): string[] {
  const result = itemFeaturesSchema.safeParse(features);
  return result.success
    ? []
    : result.error.issues.map((i) => `${i.path.map(String).join('.')}: ${i.code}`);
}

describe('parseTripSettings', () => {
  // prd 2.1, prd 3.22.3 (format defaults to 4:5)
  it('applies PRD defaults when only the seed is given', () => {
    const settings = parseTripSettings({ seed: 7 });

    expect(settings).toEqual({
      seed: 7,
      carouselSize: 10,
      look: 'natural',
      format: '4:5',
      dateRange: null,
    });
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
    const faces = makeFaces({ count: 2, boxes: [{ x: 0, y: 0, w: 0.1, h: 0.1 }] });

    expect(featureIssueKeys(makeFeatures({ faces }))).toEqual(['faces: custom']);
  });

  // prd 3.16.3, prd 3.16.4
  it('accepts faces with jawOpen and identities aligned with boxes, null for unaligned faces', () => {
    const boxes = [
      { x: 0.1, y: 0.1, w: 0.2, h: 0.3 },
      { x: 0.6, y: 0.1, w: 0.02, h: 0.03 },
    ];
    const faces = makeFaces({
      boxes,
      jawOpen: 0.3,
      identities: [Array.from(unitVector(5, FACE_IDENTITY_DIM)), null],
    });

    expect(featureIssueKeys(makeFeatures({ faces }))).toEqual([]);
  });

  // prd 3.16.3
  it('rejects identities when they are not aligned with boxes', () => {
    const faces = makeFaces({ identities: [] });

    expect(featureIssueKeys(makeFeatures({ faces }))).toEqual(['faces: custom']);
  });

  // prd 3.16.3
  it('rejects an identity when it does not have 128 values', () => {
    const faces = makeFaces({ identities: [Array.from(unitVector(0, 64))] });

    expect(featureIssueKeys(makeFeatures({ faces }))).toEqual(['faces.identities.0: too_small']);
  });

  // prd 3.16.3
  it('rejects an identity when it is not L2-normalised', () => {
    const faces = makeFaces({ identities: [new Array<number>(FACE_IDENTITY_DIM).fill(0.5)] });

    expect(featureIssueKeys(makeFeatures({ faces }))).toEqual(['faces.identities.0: custom']);
  });

  // prd 3.16.3
  it('rejects an identity when it has a non-finite value', () => {
    const identity = Array.from(unitVector(0, FACE_IDENTITY_DIM));
    identity[3] = Number.NaN;
    const faces = makeFaces({ identities: [identity] });

    expect(featureIssueKeys(makeFeatures({ faces }))).toEqual([
      'faces.identities.0.3: invalid_type',
    ]);
  });

  // prd 3.16.4
  it('rejects jawOpen when it is above 1', () => {
    const faces = makeFaces({ jawOpen: 1.2 });

    expect(featureIssueKeys(makeFeatures({ faces }))).toEqual(['faces.jawOpen: too_big']);
  });

  // prd 3.16.4
  it.each([-0.1, 1.1])('rejects aestheticPrompt when it is %s', (aestheticPrompt) => {
    expect(featureIssueKeys(makeFeatures({ aestheticPrompt }))).toHaveLength(1);
  });

  // prd 3.16.4
  it('accepts aestheticPrompt when it is null (embedding model unavailable)', () => {
    expect(featureIssueKeys(makeFeatures({ embedding: null, aestheticPrompt: null }))).toEqual([]);
  });

  // prd 2.2, prd 3.16.3, prd 3.16.4; prd 3.20.1: tone is optional and does not bump it
  it('uses analysis version 3 since face identities, jawOpen and aestheticPrompt were added', () => {
    expect(ANALYSIS_VERSION).toBe(3);
  });

  // prd 3.20.1
  it('accepts features when tone has a 64-bin luma histogram and a 0..1 midMean', () => {
    expect(featureIssueKeys(makeFeatures({ tone: makeTone() }))).toEqual([]);
  });

  // prd 3.20.1: null = not analyzed (junk, video)
  it('accepts features when tone is null', () => {
    expect(featureIssueKeys(makeFeatures({ tone: null }))).toEqual([]);
  });

  // prd 3.20.1: optional field, records cached before it keep parsing
  it('accepts features and keeps the key absent when tone is missing', () => {
    const result = itemFeaturesSchema.safeParse(makeFeatures());

    expect(result.success).toBe(true);
    expect(result.data !== undefined && 'tone' in result.data).toBe(false);
  });

  // prd 3.20.1
  it('rejects tone when the luma histogram does not have 64 bins', () => {
    const tone = makeTone({ lumaHist: new Float32Array(TONE_HIST_BINS - 1) });

    expect(featureIssueKeys(makeFeatures({ tone }))).toEqual(['tone.lumaHist: custom']);
  });

  // prd 3.20.1: shares of a normalized histogram are finite and ≥ 0
  it.each([Number.NaN, Number.POSITIVE_INFINITY, -0.1])(
    'rejects tone when a luma histogram value is %s',
    (bad) => {
      const lumaHist = makeTone().lumaHist.slice();
      lumaHist[5] = bad;

      expect(featureIssueKeys(makeFeatures({ tone: makeTone({ lumaHist }) }))).toEqual([
        'tone.lumaHist: custom',
      ]);
    },
  );

  // prd 3.20.1: midMean is mean sRGB 0..1
  it('rejects tone when a midMean channel is above 1', () => {
    const tone = makeTone({ midMean: [0.5, 1.2, 0.5] });

    expect(featureIssueKeys(makeFeatures({ tone }))).toEqual(['tone.midMean.1: too_big']);
  });

  // exactOptional: an explicit undefined is not a valid stored value
  it('rejects tone when it is explicitly undefined', () => {
    const features = { ...makeFeatures(), tone: undefined } as unknown as ItemFeatures;

    expect(featureIssueKeys(features)).toHaveLength(1);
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
