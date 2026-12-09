/**
 * Deterministic builders of synthetic core data for unit tests (reels-conventions §7).
 * Every builder returns schema-valid data; pass overrides for the fields a test cares about.
 * Item ids come from a per-module counter: call {@link resetFactories} in `beforeEach` when a test
 * relies on concrete ids.
 */
import {
  ANALYSIS_VERSION,
  type Carousel,
  type Chapter,
  COVER_OPTIONS_MAX,
  FULL_FRAME,
  HIST_BINS,
  IDENTITY_COLOR,
  type ExcludedItem,
  type ExcludeReason,
  type Faces,
  type ItemFeatures,
  makeMediaItemId,
  type PlanOverrides,
  type PhotoItem,
  type Slide,
  type Tone,
  TONE_HIST_BINS,
  type TripPlan,
  type VideoItem,
} from '../src/index';

/** 2024-05-01T08:00:00Z — base capture time of generated items. */
export const BASE_TIME_MS = Date.UTC(2024, 4, 1, 8, 0, 0);
/** Capture-time step between consecutively generated items. */
export const ITEM_STEP_MS = 60_000;
/** Dimension of synthetic embeddings. */
export const EMBEDDING_DIM = 16;

let counter = 0;

/** Resets the id/time counter so the next item is `#1` at {@link BASE_TIME_MS}. */
export function resetFactories(): void {
  counter = 0;
}

/** Unit vector along `axis` (one-hot), dimension `dim`. */
export function unitVector(axis: number, dim = EMBEDDING_DIM): Float32Array {
  const v = new Float32Array(dim);
  v[axis % dim] = 1;
  return v;
}

/** Dot product (= cosine for L2-normalized vectors). */
export function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i] ?? 0) * (b[i] ?? 0);
  return sum;
}

function normalize(v: Float64Array): Float64Array {
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return v.map((x) => x / norm);
}

/**
 * L2-normalized embedding whose cosine with `base` (normalized) equals `cosine` (−1..1).
 * The orthogonal component is built from `unitVector(seedAxis)` by Gram–Schmidt, so different
 * `seedAxis` values give different vectors with the same cosine to `base`.
 */
export function embeddingWithCosine(
  base: Float32Array,
  cosine: number,
  seedAxis = 1,
): Float32Array {
  if (!(Math.abs(cosine) <= 1)) {
    throw new Error(`embeddingWithCosine: cosine must be in [-1, 1], got ${cosine}`);
  }
  const b = normalize(Float64Array.from(base));
  for (let k = 0; k < b.length; k++) {
    const e = new Float64Array(b.length);
    e[(seedAxis + k) % b.length] = 1;
    const proj = e.reduce((s, x, i) => s + x * (b[i] ?? 0), 0);
    const orth = e.map((x, i) => x - proj * (b[i] ?? 0));
    if (Math.hypot(...orth) > 1e-6) {
      const u = normalize(orth);
      const sin = Math.sqrt(Math.max(0, 1 - cosine * cosine));
      return Float32Array.from(b, (x, i) => cosine * x + sin * (u[i] ?? 0));
    }
  }
  throw new Error('embeddingWithCosine: base must have dimension >= 2');
}

/** Tier-1 + tier-2 features of a sharp, well-exposed travel photo without faces. */
export function makeFeatures(overrides: Partial<ItemFeatures> = {}): ItemFeatures {
  return {
    analysisVersion: ANALYSIS_VERSION,
    dHash: 0x0123_4567_89ab_cdefn,
    hist: new Float32Array(HIST_BINS).fill(1 / HIST_BINS),
    embedding: unitVector(0),
    aesthetic: 5.4, // raw LAION score (prd 3.15.1); normalized per trip by rank (prd 3.15.4)
    aestheticPrompt: 0.6, // prd 3.16.4
    zeroShot: { travel: 0.97, screenshot: 0.01, document: 0.01, accidental: 0.01 },
    subject: {
      people: 0.05,
      landscape: 0.8,
      city: 0.05,
      food: 0.02,
      interior: 0.02,
      utility: 0.02,
      nightlife: 0.02,
      animal: 0.02,
    },
    sharpness: 120,
    sharpnessTileMax: 300,
    exposure: 0.7,
    colorfulness: 0.4,
    faces: null,
    ...overrides,
  };
}

/**
 * Tone features (prd 3.20.1): a flat (uniform) luma histogram and a neutral mid-gray `midMean`
 * unless overridden.
 */
export function makeTone(overrides: Partial<Tone> = {}): Tone {
  return {
    lumaHist: new Float32Array(TONE_HIST_BINS).fill(1 / TONE_HIST_BINS),
    midMean: [0.5, 0.5, 0.5],
    ...overrides,
  };
}

/**
 * Tone features (prd 3.20.1) of a photo whose median luma is `median` (0..1): 98% of the luma
 * mass in that bin, 1% pure black and 1% pure white.
 */
export function makeToneAt(median: number, midMean: Tone['midMean'] = [0.5, 0.5, 0.5]): Tone {
  const lumaHist = new Float32Array(TONE_HIST_BINS);
  const binOf = (luma: number): number =>
    Math.min(TONE_HIST_BINS - 1, Math.floor(luma * TONE_HIST_BINS));
  lumaHist[binOf(0)] = (lumaHist[binOf(0)] ?? 0) + 0.01;
  lumaHist[binOf(median)] = (lumaHist[binOf(median)] ?? 0) + 0.98;
  lumaHist[binOf(1)] = (lumaHist[binOf(1)] ?? 0) + 0.01;
  return { lumaHist, midMean };
}

/**
 * Face analysis with one face per box (`count = boxes.length`); default: one face covering 10%
 * of the frame, neutral smile, eyes open, mouth closed, no identities.
 */
export function makeFaces(overrides: Partial<Faces> = {}): Faces {
  const boxes = overrides.boxes ?? [{ x: 0.4, y: 0.3, w: 0.25, h: 0.4 }];
  return {
    count: boxes.length,
    boxes,
    smile: 0,
    eyesOpen: 1,
    jawOpen: 0,
    identities: boxes.map(() => null),
    ...overrides,
  };
}

function nextIndex(): number {
  counter += 1;
  return counter;
}

/** Extra factory input: `File.lastModified` used for the id (defaults to `capturedAt`). */
export type ItemFactoryOptions = { readonly lastModifiedMs?: number };

type IdentityDefaults = {
  readonly relativePath: string;
  readonly sizeBytes: number;
  readonly capturedAt: number;
};

/**
 * Resolves `relativePath`, `fileName`, `sizeBytes`, `capturedAt` and `id` after overrides, so the
 * id always matches the final path/size/lastModified (prd 2.2) unless `id` is overridden.
 */
function resolveIdentity(
  defaults: IdentityDefaults,
  overrides: Partial<PhotoItem> | Partial<VideoItem>,
  lastModifiedMs: number | undefined,
): Pick<PhotoItem, 'id' | 'fileName' | 'relativePath' | 'sizeBytes' | 'capturedAt'> {
  const relativePath = overrides.relativePath ?? defaults.relativePath;
  const sizeBytes = overrides.sizeBytes ?? defaults.sizeBytes;
  const capturedAt = overrides.capturedAt ?? defaults.capturedAt;
  return {
    id: overrides.id ?? makeMediaItemId(relativePath, sizeBytes, lastModifiedMs ?? capturedAt),
    fileName: overrides.fileName ?? relativePath.slice(relativePath.lastIndexOf('/') + 1),
    relativePath,
    sizeBytes,
    capturedAt,
  };
}

/** A 4000×3000 JPEG photo with EXIF date; `n`-th item is captured `n − 1` minutes after base. */
export function makePhoto(
  overrides: Partial<PhotoItem> = {},
  options: ItemFactoryOptions = {},
): PhotoItem {
  const n = nextIndex();
  const defaults = {
    relativePath: `trip/IMG_${String(n).padStart(4, '0')}.jpg`,
    sizeBytes: 3_000_000 + n,
    capturedAt: BASE_TIME_MS + (n - 1) * ITEM_STEP_MS,
  };
  return {
    kind: 'photo',
    format: 'jpeg',
    width: 4000,
    height: 3000,
    capturedAtSource: 'exif',
    tzOffsetMin: 180,
    gps: { lat: 41.0082, lon: 28.9784 },
    device: 'Apple iPhone 15',
    features: makeFeatures(),
    ...overrides,
    ...resolveIdentity(defaults, overrides, options.lastModifiedMs),
  };
}

/** A 10 s 1080×1920 MP4 video with container date; shares the counter with {@link makePhoto}. */
export function makeVideo(
  overrides: Partial<VideoItem> = {},
  options: ItemFactoryOptions = {},
): VideoItem {
  const n = nextIndex();
  const defaults = {
    relativePath: `trip/VID_${String(n).padStart(4, '0')}.mp4`,
    sizeBytes: 30_000_000 + n,
    capturedAt: BASE_TIME_MS + (n - 1) * ITEM_STEP_MS,
  };
  return {
    kind: 'video',
    format: 'mp4',
    width: 1080,
    height: 1920,
    capturedAtSource: 'container',
    tzOffsetMin: null,
    gps: null,
    device: 'Apple iPhone 15',
    durationSec: 10,
    features: makeFeatures({ sharpness: null, exposure: null, colorfulness: null }),
    ...overrides,
    ...resolveIdentity(defaults, overrides, options.lastModifiedMs),
  };
}

/** A centered 4:5 crop slide of a 4:3 landscape photo with the identity color (prd 3.20.2). */
export function makeSlide(itemId: string, overrides: Partial<Slide> = {}): Slide {
  return {
    itemId,
    mode: 'crop',
    crop: { x: 0.2, y: 0, w: 0.6, h: 1 },
    color: IDENTITY_COLOR,
    ...overrides,
  };
}

/** A `fit` slide (full frame). */
export function makeFitSlide(itemId: string): Slide {
  return makeSlide(itemId, { mode: 'fit', crop: FULL_FRAME });
}

/**
 * Carousel of `itemIds` in the given order; the first id is the cover and `coverOptions` are the
 * first ids, as `buildPlan` fills them (prd 3.16.7).
 */
export function makeCarousel(itemIds: ReadonlyArray<string>): Carousel {
  const [coverId] = itemIds;
  if (coverId === undefined) throw new Error('makeCarousel: at least one item is required');
  const coverOptions = [...new Set(itemIds)].slice(0, COVER_OPTIONS_MAX);
  return { coverId, slides: itemIds.map((id) => makeSlide(id)), coverOptions };
}

/**
 * Chapter `index` (1-based) of `photoCount` photo ids (and `videoCount` video ids) captured one
 * minute apart from `dateFrom`. With ≥ 3 photos the carousel contains every photo (prd 3.6.5).
 */
export function makeChapter(
  index: number,
  options: {
    readonly photoCount?: number;
    readonly videoCount?: number;
    readonly dateFrom?: number;
    readonly overrides?: Partial<Chapter>;
  } = {},
): Chapter {
  const { photoCount = 4, videoCount = 0, overrides = {} } = options;
  const dateFrom = options.dateFrom ?? BASE_TIME_MS + (index - 1) * 86_400_000;
  const itemIds = Array.from({ length: photoCount }, (_, i) => `ch${index}-p${i + 1}`);
  const videoIds = Array.from({ length: videoCount }, (_, i) => `ch${index}-v${i + 1}`);
  return {
    id: `chapter-${index}`,
    title: `Day ${index}`,
    place: { name: 'Istanbul', country: 'TR' },
    dateFrom,
    dateTo: dateFrom + Math.max(0, photoCount + videoCount - 1) * ITEM_STEP_MS,
    itemIds,
    videoIds,
    carousel: photoCount >= 3 ? makeCarousel(itemIds) : null,
    alternates: [],
    ...overrides,
  };
}

/**
 * Valid plan with two chapters (4 and 3 photos, both with carousels), no summary, no exclusions.
 * Use {@link makeSummary} for a summary built from the given chapters.
 */
export function makePlan(overrides: Partial<TripPlan> = {}): TripPlan {
  return {
    version: 1,
    seed: 42,
    look: 'natural',
    carouselSize: 10,
    format: '4:5',
    chapters: [makeChapter(1), makeChapter(2, { photoCount: 3 })],
    summary: null,
    excluded: [],
    undated: [],
    suspects: [],
    ...overrides,
  };
}

/** Summary whose slides are the first photo of each chapter. */
export function makeSummary(chapters: ReadonlyArray<Chapter>): NonNullable<TripPlan['summary']> {
  const ids = chapters.flatMap((c) => c.itemIds.slice(0, 1));
  return { title: 'Trip summary', carousel: makeCarousel(ids), alternates: [] };
}

/**
 * Excluded item; pass `duplicateOf` for `exact_duplicate`/`near_duplicate` only (prd 2.3).
 * The result is cast: invalid combinations are allowed on purpose for negative tests.
 */
export function makeExcluded(
  itemId: string,
  reason: ExcludeReason,
  duplicateOf?: string,
): ExcludedItem {
  return (
    duplicateOf === undefined ? { itemId, reason } : { itemId, reason, duplicateOf }
  ) as ExcludedItem;
}

/** Plan overrides: version 1, no edits unless given. */
export function makeOverrides(overrides: Partial<PlanOverrides> = {}): PlanOverrides {
  return {
    version: 1,
    carousels: {},
    restored: [],
    clearedSuspects: [],
    confirmedSuspects: [],
    ...overrides,
  };
}

/** dHash patterns 64 bits apart, so consecutive generated photos are never near-duplicates. */
const DISTINCT_HASHES = [0n, 0xffff_ffff_ffff_ffffn] as const;

/**
 * `count` photos one minute apart from `startMs` that are not near-duplicates of each other
 * (prd 3.4): alternating opposite dHashes and one-hot embeddings along axes `firstAxis + i`
 * (pass a different `firstAxis` per day so photos of different days are distinct slides too,
 * prd 3.16.2). Aesthetic decreases with the index (raw `6.6 − 0.04·i`, so its trip rank too,
 * prd 3.15.4): the first photo is the best cover (prd 3.7.2).
 */
export function makeDistinctPhotos(
  count: number,
  startMs: number,
  overrides: Partial<PhotoItem> = {},
  firstAxis = 0,
): PhotoItem[] {
  return Array.from({ length: count }, (_, i) =>
    makePhoto({
      capturedAt: startMs + i * ITEM_STEP_MS,
      features: makeFeatures({
        dHash: DISTINCT_HASHES[i % 2] ?? 0n,
        embedding: unitVector(firstAxis + i),
        aesthetic: 6.6 - 0.04 * i, // raw; strictly decreasing
      }),
      ...overrides,
    }),
  );
}
