import { z } from 'zod';

import { HIST_BINS } from '../constants';
import { type Rect, rectSchema } from './geometry';

/**
 * Version of the feature extraction. Bump whenever any feature changes meaning or computation:
 * cached features with another version are discarded (prd 2.2, prd 3.9.1).
 */
export const ANALYSIS_VERSION = 2; // prd 3.15.1: subject, raw aesthetic, sharpnessTileMax

/** Zero-shot junk labels (prd 2.2, prd 3.3). */
export const JUNK_LABELS = ['screenshot', 'document', 'accidental'] as const;

/** Zero-shot junk label (prd 2.2). */
export type JunkLabel = (typeof JUNK_LABELS)[number];

/** All zero-shot labels: junk labels + `travel` (prd 3.3). */
export const ZERO_SHOT_LABELS = ['travel', ...JUNK_LABELS] as const;

/** Zero-shot label (prd 3.3). */
export type ZeroShotLabel = (typeof ZERO_SHOT_LABELS)[number];

/** Softmax probabilities per zero-shot label, each 0..1, summing to ~1 (prd 3.3). */
export type ZeroShotScores = Readonly<Record<ZeroShotLabel, number>>;

/**
 * Subject labels (prd 3.15.1), in the order of `prompts.json` `subjectLabels`. Scored by a second
 * softmax, independent of the zero-shot junk labels.
 */
export const SUBJECT_LABELS = [
  'people',
  'landscape',
  'city',
  'food',
  'interior',
  'utility',
  'nightlife',
  'animal',
] as const;

/** Subject label (prd 3.15.1). */
export type SubjectLabel = (typeof SUBJECT_LABELS)[number];

/** Softmax probabilities per subject label, each 0..1, summing to ~1 (prd 3.15.1). */
export type SubjectScores = Readonly<Record<SubjectLabel, number>>;

/**
 * Face analysis of an image (prd 2.2). `boxes` are normalized rects (0..1).
 * `smile` and `eyesOpen` (0..1) are meaningful only when `count > 0` (0 otherwise).
 */
export type Faces = {
  readonly count: number;
  readonly boxes: ReadonlyArray<Rect>;
  readonly smile: number;
  readonly eyesOpen: number;
};

/**
 * Analysis features of one item (prd 2.2).
 *
 * Tier 1 (prd 3.2.1, every analyzed item): `dHash`, `hist`, `embedding`, `zeroShot`, `subject`,
 * `aesthetic`. `embedding`/`zeroShot`/`subject`/`aesthetic` are `null` when the embedding model is unavailable (prd 3.2.6)
 * or, for `embedding`, a video has no poster (prd 3.2.3).
 *
 * Tier 2 (prd 3.2.2, only survivors of junk/near-dup checks + near-dup group members):
 * `sharpness`, `sharpnessTileMax`, `exposure`, `colorfulness`, `faces` are `null` until tier 2 ran
 * for the item.
 * `faces` is also `null` when the face model is unavailable (prd 3.2.6).
 *
 * Typed arrays are shared, not copied: they must never be mutated.
 */
export type ItemFeatures = {
  /** {@link ANALYSIS_VERSION} at extraction time. */
  readonly analysisVersion: number;
  /** 64-bit difference hash (unsigned). */
  readonly dHash: bigint;
  /** Normalized color histogram, {@link HIST_BINS} bins. */
  readonly hist: Float32Array;
  /** L2-normalized image embedding (CLIP-class, dimension D). */
  readonly embedding: Float32Array | null;
  /**
   * Raw LAION aesthetic predictor V1 score `s` (finite, typically ≈ 1..10; prd 3.15.1). Core maps
   * it to 0..1 itself as the per-trip percentile rank (`aestheticRankNorm`, prd 3.15.4).
   */
  readonly aesthetic: number | null;
  readonly zeroShot: ZeroShotScores | null;
  /** Subject softmax (prd 3.15.1); `null` when the embedding is `null`. */
  readonly subject: SubjectScores | null;
  /** Raw sharpness (variance of Laplacian); normalized per trip in prd 3.3 (`sharpnessNorm`). */
  readonly sharpness: number | null;
  /**
   * Max over a 4×4 tile grid of the per-tile Laplacian variance of the 512 px luma (prd 3.15.1),
   * ≥ 0: the sharpness of the sharpest region.
   */
  readonly sharpnessTileMax: number | null;
  /** Exposure quality 0..1 (prd 3.5 formula). */
  readonly exposure: number | null;
  /** Colorfulness 0..1 (Hasler–Süsstrunk, min(1, M/100), prd 3.5). */
  readonly colorfulness: number | null;
  readonly faces: Faces | null;
};

const unit = z.number().min(0).max(1);
const DHASH_MAX = (1n << 64n) - 1n;

/** Validates {@link ItemFeatures} at untrusted boundaries (worker messages, IndexedDB cache). */
export const itemFeaturesSchema: z.ZodType<ItemFeatures> = z.object({
  analysisVersion: z.number().int().min(1),
  dHash: z.bigint().min(0n).max(DHASH_MAX),
  hist: z.instanceof(Float32Array).refine((h) => h.length === HIST_BINS, {
    message: `hist must have ${HIST_BINS} bins`,
  }),
  embedding: z
    .instanceof(Float32Array)
    .refine((e) => e.length > 0, { message: 'embedding must not be empty' })
    .nullable(),
  aesthetic: z.number().finite().nullable(), // prd 3.15.1: raw LAION score
  zeroShot: z
    .object({ travel: unit, screenshot: unit, document: unit, accidental: unit })
    .nullable(),
  subject: z
    .object({
      people: unit,
      landscape: unit,
      city: unit,
      food: unit,
      interior: unit,
      utility: unit,
      nightlife: unit,
      animal: unit,
    })
    .nullable(),
  sharpness: z.number().min(0).nullable(),
  sharpnessTileMax: z.number().min(0).nullable(),
  exposure: unit.nullable(),
  colorfulness: unit.nullable(),
  faces: z
    .object({
      count: z.number().int().min(0),
      boxes: z.array(rectSchema),
      smile: unit,
      eyesOpen: unit,
    })
    .refine((f) => f.boxes.length === f.count, { message: 'faces.boxes.length must equal count' })
    .nullable(),
});
