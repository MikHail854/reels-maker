/**
 * Deterministic builders of synthetic analysis data for analysis-web tests (reels-conventions §7).
 * Every builder returns `itemFeaturesSchema`-valid data; pass overrides for the fields a test
 * cares about.
 */
import {
  ANALYSIS_VERSION,
  FACE_IDENTITY_DIM,
  HIST_BINS,
  type ItemFeatures,
  type Tone,
  TONE_HIST_BINS,
} from '@trip-pack/core';

/** Largest unsigned 64-bit dHash. */
export const DHASH_MAX = (1n << 64n) - 1n;

/** Normalized-looking histogram with {@link HIST_BINS} bins; `seed` varies the values. */
export function hist(seed = 1): Float32Array {
  return Float32Array.from({ length: HIST_BINS }, (_, i) => ((i * seed) % 7) / 97 + 1e-7 * i);
}

/** Tone features (prd 3.20.1): a normalized luma histogram and a mid-tone mean. */
export function tone(seed = 1): Tone {
  const raw = Array.from({ length: TONE_HIST_BINS }, (_, i) => ((i * seed) % 5) + 1);
  const total = raw.reduce((a, b) => a + b, 0);
  return {
    lumaHist: Float32Array.from(raw, (v) => v / total),
    midMean: [0.52, 0.47, 0.41],
  };
}

/** A 128-d L2-normalised face identity (prd 3.16.3). */
export const IDENTITY: ReadonlyArray<number> = Array.from({ length: FACE_IDENTITY_DIM }, (_, i) =>
  i === 0 ? 0.6 : i === 1 ? 0.8 : 0,
);

/** Tier-1-only features (tier-2 fields null). */
export function tier1(overrides: Partial<ItemFeatures> = {}): ItemFeatures {
  return {
    analysisVersion: ANALYSIS_VERSION,
    dHash: 0x0123_4567_89ab_cdefn,
    hist: hist(),
    embedding: Float32Array.from([0.6, 0.8, 0, -0.1234567]),
    aesthetic: 5.4321,
    aestheticPrompt: 0.625,
    zeroShot: { travel: 0.7, screenshot: 0.1, document: 0.1, accidental: 0.1 },
    subject: {
      people: 0.3,
      landscape: 0.3,
      city: 0.1,
      food: 0.1,
      interior: 0.05,
      utility: 0.05,
      nightlife: 0.05,
      animal: 0.05,
    },
    sharpness: null,
    sharpnessTileMax: null,
    exposure: null,
    colorfulness: null,
    faces: null,
    ...overrides,
  };
}

/** Tier-1 + tier-2 features. */
export function tier2(overrides: Partial<ItemFeatures> = {}): ItemFeatures {
  return tier1({
    sharpness: 1234.5,
    sharpnessTileMax: 2345.5,
    exposure: 0.83,
    colorfulness: 0.27,
    faces: {
      count: 1,
      boxes: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.4 }],
      smile: 0.9,
      eyesOpen: 1,
      jawOpen: 0.25,
      identities: [IDENTITY], // prd 3.16.3: cached on the device like the CLIP embedding
    },
    tone: tone(),
    ...overrides,
  });
}
