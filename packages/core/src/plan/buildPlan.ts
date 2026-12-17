/**
 * TripPlan builder (prd 2.3): features → junk → suspects → near-duplicates → chapters →
 * carousels → summary → zod-validated plan. Pure and synchronous: the same input (incl. seed)
 * gives a byte-identical plan, so settings changes rebuild it from cached features (prd 3.9.4).
 */
import { type ChapterDraft, nameChapters } from '../chapters/naming';
import type { GeoDataset } from '../chapters/geo';
import { segmentChapters } from '../chapters/segment';
import { enhanceSlides } from '../carousel/enhance';
import { buildSlide } from '../carousel/framing';
import {
  CAROUSEL_MIN_SLIDES,
  type CarouselCandidate,
  CHAPTER_FLOOR_PERCENTILE,
  coverScore,
  rankAlternates,
  selectChapterCarousel,
  strengthFloor,
  SUMMARY_FLOOR_PERCENTILE,
} from '../carousel/select';
import {
  SUMMARY_MIN_CHAPTER_CAROUSELS,
  type SummaryCandidate,
  selectSummaryCarousel,
  summaryAlternates,
  summaryTitle,
} from '../carousel/summary';
import { SUMMARY_ALTERNATES_MAX, COVER_OPTIONS_MAX } from '../constants';
import { findNearDuplicates, type NearDuplicate } from '../dedupe/nearDup';
import { compareCaptureOrder } from '../ingest/limit';
import { classifyJunk } from '../junk/junkRules';
import {
  sharpnessNorm,
  sharpnessP95,
  sharpnessTileP50,
  subjectSharpNorm,
} from '../quality/normalize';
import { aestheticRankNorm } from '../quality/aesthetic';
import { faceTerm, QUALITY_NO_METRICS, qualityScore } from '../quality/quality';
import { analyzeIdentities, type TripIdentities } from '../quality/identity';
import { photoKind, type SubjectKind } from '../quality/subject';
import { isWasteScene, snapshotFactor } from '../quality/wasteScene';
import { mulberry32, shuffle } from '../rng';
import { localDayNumber, toLocalWallMs, type OffsetResolver } from '../time/localWall';
import type { SubjectScores, ZeroShotScores } from '../types/features';
import type { MediaItem, PhotoItem } from '../types/media';
import {
  type Carousel,
  type Chapter,
  type ExcludedItem,
  type ExcludeReason,
  parseTripPlan,
  type PlanOverrides,
  SUMMARY_KEY,
  type SuspectItem,
  type TripPlan,
  type TripSummary,
} from '../types/plan';
import { SLIDE_FORMAT_DEFAULT, type SlideFormat, type TripSettings } from '../types/request';

/** Input of {@link buildPlan}: everything the plan depends on (prd 3.9.4). */
export type BuildPlanInput = {
  /** Analysable items of the trip (photos and videos), any order; ids unique. */
  readonly items: ReadonlyArray<MediaItem>;
  /**
   * Items excluded by ingest (`exact_duplicate` with `duplicateOf`, `out_of_range`,
   * `unsupported`, `decode_failed`); copied to `excluded` first, never restorable here. An id
   * that is also in `items` is treated as excluded.
   */
  readonly preExcluded: ReadonlyArray<ExcludedItem>;
  /** Undated item ids from ingest (`capturedAtSource = "fileModified"`), echoed into the plan. */
  readonly undated: ReadonlyArray<string>;
  /** `format` (prd 3.22.3) is optional here and defaults to `4:5`. */
  readonly settings: Pick<TripSettings, 'carouselSize' | 'look' | 'seed'> & {
    readonly format?: SlideFormat;
  };
  /** Reverse-geocoding dataset (prd 3.10); `null` → chapters without places. */
  readonly geo: GeoDataset | null;
  /** Local-time offset for items without `tzOffsetMin` (prd 3.6.1), see `segmentChapters`. */
  readonly fallbackOffsetMin: number | OffsetResolver;
  /**
   * User overrides; only `restored`, `clearedSuspects` and `confirmedSuspects` are applied here
   * (they change which items are kept). Carousel edits are applied by `applyOverrides`.
   */
  readonly overrides: PlanOverrides;
};

/** Per-photo analysis state while building. */
type PhotoState = {
  readonly photo: PhotoItem;
  readonly nonAestheticQuality: number;
  readonly quality: number;
  /** `aestheticNorm` 0..1 (per-trip rank, prd 3.15.4), `null` without aesthetic. */
  readonly aesthetic: number | null;
  /** Exclusion reason, `null` when kept. */
  excluded: ExcludeReason | null;
  duplicateOf: string | null;
  /** Kept only because the user restored it: not a carousel candidate on generation. */
  restored: boolean;
  suspect: boolean;
};

/** Exclusion reasons computed by core that a `restored` override undoes (prd 3.11.3). */
const RESTORABLE: ReadonlySet<ExcludeReason> = new Set([
  'near_duplicate',
  'screenshot',
  'blurry',
  'dark',
  'accidental',
  'document',
]);

/** Scoring inputs of one photo (prd 3.5); every value is `null` when unavailable. */
export type PhotoTerms = {
  /** `min(1, sharpness / P95)` 0..1 (prd 3.3); debug comparison only since prd 3.15.2. */
  readonly sharpnessNorm: number | null;
  /** `min(1, sharpnessTileMax / P50)` 0..1 — the sharpness metric of quality and `blurry` (prd 3.15.2). */
  readonly subjectSharpNorm: number | null;
  readonly exposure: number | null;
  readonly colorfulness: number | null;
  /** `aestheticNorm` 0..1 used by quality/cover: per-trip percentile rank of the raw score (prd 3.15.4). */
  readonly aesthetic: number | null;
  /** Raw LAION score as stored in the features (prd 3.15.1). */
  readonly aestheticRaw: number | null;
  /** Prompt aesthetic 0..1 as stored (prd 3.16.4); debug/eval only, not scored (T34 owner decision). */
  readonly aestheticPrompt: number | null;
  /** Subject softmax (prd 3.15.1). */
  readonly subject: SubjectScores | null;
  /** Raw max tile sharpness (prd 3.15.1). */
  readonly sharpnessTileMax: number | null;
  /** {@link faceTerm} 0..1. */
  readonly face: number | null;
  readonly zeroShot: ZeroShotScores | null;
  readonly faceCount: number | null;
  /** 0..1, `null` without faces. */
  readonly smile: number | null;
  /** 0..1, `null` without faces. */
  readonly eyesOpen: number | null;
  /** 0..1, `null` without faces (prd 3.16.4); debug/eval only until T34. */
  readonly jawOpen: number | null;
  /** Largest trip-member face area 0..1 (prd 3.16.3); `null` without one or without identities. */
  readonly memberFace: number | null;
  /** Largest stranger face area 0..1 among faces with identities (prd 3.16.3); `null` without one. */
  readonly strangerFace: number | null;
  /** Largest face area without identity 0..1 (prd 3.16.3); `null` without one or without clustering. */
  readonly unknownFace: number | null;
  /**
   * Faceless people (prd 3.16.3): `subject.people ≥ 0.35` without a member or deciding face in a
   * trip with members — not `people`, kind factor × 0.7.
   */
  readonly facelessPeople: boolean;
  /** Subject kind (prd 3.15.3, 3.16.3), `null` without subject scores and qualifying faces. */
  readonly subjectKind: SubjectKind | null;
  /**
   * Penalty factor applied to cover and MMR quality (prd 3.15.3), incl. the 0.7 stranger-beside-
   * member factor (prd 3.16.3); 1 for `null`.
   */
  readonly kindFactor: number;
};

/** Scores of one photo exactly as {@link buildPlan} uses them. */
export type PhotoScore = {
  readonly nonAestheticQuality: number;
  /** Quality 0..1 (prd 3.5). */
  readonly quality: number;
  /** Cover score 0..1 including the subject-kind factor (prd 3.7.2, prd 3.15.3). */
  readonly cover: number;
  readonly terms: PhotoTerms;
};

/**
 * Scorer of photos against the trip's references computed over `photos` — the photo set
 * {@link buildPlan} analyses (items minus `preExcluded`): P50 of `sharpnessTileMax` (prd 3.15.2,
 * used by quality and `blurry`), P95 of `sharpness` (prd 3.3, debug term only) and the aesthetic
 * ranking (prd 3.15.4, used by quality and cover). The returned function gives quality (prd 3.5),
 * cover (prd 3.7.2, prd 3.15.4, kind-weighted per prd 3.15.3) and the raw terms of any photo.
 * The subject kind uses the trip-member view of the photo from `identities` (prd 3.16.3; see
 * {@link keptIdentities}); a photo not in it (excluded) or `identities = null` gets the prd 3.15.3
 * kind. Quality never depends on `identities`.
 */
export function photoScorer(
  photos: ReadonlyArray<PhotoItem>,
  identities: TripIdentities | null = null,
): (photo: PhotoItem) => PhotoScore {
  const p95 = sharpnessP95(photos.map((p) => p.features?.sharpness ?? null)); // prd 3.3
  const p50 = sharpnessTileP50(photos.map((p) => p.features?.sharpnessTileMax ?? null)); // prd 3.15.2
  const aestheticNorm = aestheticRankNorm(photos.map((p) => p.features?.aesthetic ?? null)); // prd 3.15.4
  return (photo) => {
    const f = photo.features;
    const subjectSharp = subjectSharpNorm(f?.sharpnessTileMax ?? null, p50);
    const aesthetic = aestheticNorm(f?.aesthetic ?? null);
    const quality = f === null ? QUALITY_NO_METRICS : qualityScore(f, subjectSharp, aesthetic);
    const nonAestheticQuality =
      f === null || aesthetic === null ? quality : qualityScore(f, subjectSharp, null);
    const faces = f?.faces ?? null;
    const hasFace = faces !== null && faces.count > 0;
    const identity = identities?.byId.get(photo.id) ?? null;
    const { kind, factor: base, facelessPeople } = photoKind(f, identity);
    const factor = base * (kind === 'people' ? 1 : snapshotFactor(f?.embedding ?? null, aesthetic)); // prd 3.15.3, 3.16.3
    return {
      quality,
      nonAestheticQuality,
      cover: coverScore({ nonAestheticQuality, quality, aesthetic, kindFactor: factor }),
      terms: {
        sharpnessNorm: sharpnessNorm(f?.sharpness ?? null, p95),
        subjectSharpNorm: subjectSharp,
        exposure: f?.exposure ?? null,
        colorfulness: f?.colorfulness ?? null,
        aesthetic,
        aestheticRaw: f?.aesthetic ?? null,
        aestheticPrompt: f?.aestheticPrompt ?? null,
        subject: f?.subject ?? null,
        sharpnessTileMax: f?.sharpnessTileMax ?? null,
        face: faceTerm(faces),
        zeroShot: f?.zeroShot ?? null,
        faceCount: faces?.count ?? null,
        smile: hasFace ? faces.smile : null,
        eyesOpen: hasFace ? faces.eyesOpen : null,
        jawOpen: hasFace ? faces.jawOpen : null,
        memberFace: identity?.memberFace ?? null,
        strangerFace: identity?.strangerFace ?? null,
        unknownFace: identity?.unknownFace ?? null,
        facelessPeople,
        subjectKind: kind,
        kindFactor: factor,
      },
    };
  };
}

/**
 * Trip members and strangers (prd 3.16.3) over the kept photos: `photos` (all analysed photos,
 * in item order) minus `excludedIds`. The full clustering is memoised by
 * {@link analyzeIdentities}, so `buildPlan` and `explainPlan` over the same features cluster once.
 */
export function keptIdentities(
  photos: ReadonlyArray<PhotoItem>,
  excludedIds: ReadonlySet<string>,
): TripIdentities {
  return analyzeIdentities(
    photos.map((p) => ({ id: p.id, faces: p.features?.faces ?? null })),
    excludedIds,
  );
}

/** Analysable items of the plan input: `items` minus ingest exclusions (prd 2.3). */
export function analysedItems(input: Pick<BuildPlanInput, 'items' | 'preExcluded'>): MediaItem[] {
  const preIds = new Set(input.preExcluded.map((e) => e.itemId));
  return input.items.filter((i) => !preIds.has(i.id));
}

/** Quality, aesthetic rank, junk and suspect state of every photo (prd 3.3, 3.5, 3.11.3, 3.11.6, 3.15.4). */
function classifyPhotos(photos: ReadonlyArray<PhotoItem>, o: PlanOverrides): PhotoState[] {
  const score = photoScorer(photos);
  const restored = new Set(o.restored);
  const cleared = new Set(o.clearedSuspects);
  const confirmed = new Set(o.confirmedSuspects);
  return photos.map((photo) => {
    const { quality, nonAestheticQuality, terms } = score(photo);
    const verdict = classifyJunk(photo, terms.subjectSharpNorm);
    const state: PhotoState = {
      photo,
      quality,
      nonAestheticQuality,
      aesthetic: terms.aesthetic,
      excluded: null,
      duplicateOf: null,
      restored: false,
      suspect: false,
    };
    if (verdict.kind === 'excluded') state.excluded = verdict.reason;
    else if (verdict.kind === 'suspect' && confirmed.has(photo.id)) state.excluded = verdict.reason;
    else if (verdict.kind === 'suspect') state.suspect = !cleared.has(photo.id);
    if (state.excluded !== null && RESTORABLE.has(state.excluded) && restored.has(photo.id)) {
      state.excluded = null;
      state.restored = true;
    }
    return state;
  });
}

/**
 * Near-duplicates (prd 3.4) over dated, kept photos with features; restored junk is kept
 * regardless and not compared. A restored near-duplicate stays kept (prd 3.11.3).
 */
function markNearDuplicates(states: ReadonlyArray<PhotoState>, restoredIds: ReadonlySet<string>) {
  const byId = new Map(states.map((s) => [s.photo.id, s]));
  const candidates = states.flatMap((s) => {
    const f = s.photo.features;
    if (s.excluded !== null || s.restored || f === null) return [];
    if (s.photo.capturedAtSource === 'fileModified') return [];
    return [
      {
        id: s.photo.id,
        capturedAt: s.photo.capturedAt,
        dHash: f.dHash,
        embedding: f.embedding,
        quality: s.quality,
      },
    ];
  });
  const { duplicates } = findNearDuplicates(candidates);
  const result: NearDuplicate[] = [];
  for (const d of duplicates) {
    const state = byId.get(d.itemId);
    if (state === undefined) continue;
    if (restoredIds.has(d.itemId)) {
      state.restored = true;
      continue;
    }
    state.excluded = 'near_duplicate';
    state.duplicateOf = d.duplicateOf;
    state.suspect = false;
    result.push(d);
  }
  return result;
}

/** Selection inputs of one photo, incl. its subject kind and factor (prd 3.15.3, 3.16.3). */
function toCandidate(
  s: PhotoState,
  order: number,
  tieRank: number,
  identities: TripIdentities,
): CarouselCandidate {
  const f = s.photo.features;
  const { kind, factor: base } = photoKind(f, identities.byId.get(s.photo.id) ?? null);
  const factor = base * (kind === 'people' ? 1 : snapshotFactor(f?.embedding ?? null, s.aesthetic));
  return {
    id: s.photo.id,
    order,
    quality: s.quality,
    nonAestheticQuality: s.nonAestheticQuality,
    aesthetic: s.aesthetic, // prd 3.15.4
    embedding: f?.embedding ?? null,
    dHash: f?.dHash ?? null,
    hist: f?.hist ?? null, // prd 3.16.6 colorFlow
    tieRank,
    kind,
    kindFactor: factor,
  };
}

/** Everything the carousel steps look up by id. */
type Context = {
  readonly states: ReadonlyMap<string, PhotoState>;
  readonly candidates: ReadonlyMap<string, CarouselCandidate>;
  /** Near-duplicate ids per winner id (prd 3.7.5). */
  readonly dupsOf: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly carouselSize: number;
  /** Slide format the slides are framed for (prd 3.22.3). */
  readonly format: SlideFormat;
  /** Analysed photos by id (slide colors, prd 3.20). */
  readonly photos: ReadonlyMap<string, PhotoItem>;
};

/** Trip quality floors (prd 3.16.5, prd 3.18.2); `null` = no floor (no carousel candidates). */
type Floors = {
  /**
   * `F_trip` = P50 of the strengths of all carousel candidates; each chapter uses
   * `min(F_trip, P50(chapter))` (prd 3.18.2, see {@link chapterFloor}).
   */
  readonly trip: number | null;
  /** `F_summary` = P90 of the same strengths. */
  readonly summary: number | null;
};

function buildContext(
  states: ReadonlyArray<PhotoState>,
  dups: ReadonlyArray<NearDuplicate>,
  identities: TripIdentities,
  seed: number,
  carouselSize: number,
  format: SlideFormat,
): Context {
  const sorted = states.map((s) => s.photo).sort(compareCaptureOrder);
  const tieOrder = shuffle(
    mulberry32(seed),
    sorted.map((p) => p.id),
  ); // prd 2.1 tie-breaks
  const tieRank = new Map(tieOrder.map((id, i) => [id, i]));
  const order = new Map(sorted.map((p, i) => [p.id, i]));
  const byId = new Map(states.map((s) => [s.photo.id, s]));
  const candidates = new Map(
    states.map((s) => [
      s.photo.id,
      toCandidate(s, order.get(s.photo.id) ?? 0, tieRank.get(s.photo.id) ?? 0, identities),
    ]),
  );
  const dupsOf = new Map<string, string[]>();
  for (const d of dups) {
    const list = dupsOf.get(d.duplicateOf);
    if (list === undefined) dupsOf.set(d.duplicateOf, [d.itemId]);
    else list.push(d.itemId);
  }
  const photos = new Map(states.map((s) => [s.photo.id, s.photo]));
  return { states: byId, candidates, dupsOf, carouselSize, format, photos };
}

/**
 * Kept photo ids usable on generation: not an uncleared suspect, not restored (prd 3.7.0), not a
 * `stranger` photo (prd 3.16.3: it stays an alternate).
 */
function isGenerationCandidate(ctx: Context, id: string): boolean {
  const s = ctx.states.get(id);
  if (s === undefined || s.suspect || s.restored) return false;
  const c = ctx.candidates.get(id);
  return (
    c !== undefined && c.kind !== 'stranger' && (c.kind === 'people' || !isWasteScene(c.embedding))
  );
}

function candidatesOf(ctx: Context, ids: ReadonlyArray<string>): CarouselCandidate[] {
  return ids.flatMap((id) => {
    const c = ctx.candidates.get(id);
    return c !== undefined && isGenerationCandidate(ctx, id) ? [c] : [];
  });
}

/**
 * Quality floors (prd 3.16.5, prd 3.18.2) over the trip-wide carousel candidates — the union of the chapter
 * carousel candidates of every chapter eligible for a carousel (prd 3.6.5) — with strength =
 * the cover score selection uses. Independent of `carouselSize`.
 */
function tripFloors(ctx: Context, drafts: ReadonlyArray<ChapterDraft>): Floors {
  const strengths = drafts
    .filter((d) => d.hasCarousel)
    .flatMap((d) => candidatesOf(ctx, d.itemIds).map(coverScore));
  return {
    trip: strengthFloor(strengths, CHAPTER_FLOOR_PERCENTILE),
    summary: strengthFloor(strengths, SUMMARY_FLOOR_PERCENTILE),
  };
}

/**
 * Carousel `key` of `ids` in their automatic order; `coverOptions` = the first
 * {@link COVER_OPTIONS_MAX} slide ids of that order (prd 3.16.7). Slide colors: per-photo
 * estimate + harmonization at full strength, on (prd 3.20.3–3.20.5 defaults) — exactly what
 * `applyOverrides` produces without `enhance` overrides.
 */
function toCarousel(ctx: Context, key: string, ids: ReadonlyArray<string>): Carousel | null {
  const built = ids.flatMap((id) => {
    const s = ctx.states.get(id);
    return s === undefined ? [] : [buildSlide(s.photo, { format: ctx.format })];
  });
  const slides = enhanceSlides(built, key, ctx.photos, undefined);
  const first = slides[0];
  if (first === undefined) return null;
  const coverOptions = slides.slice(0, COVER_OPTIONS_MAX).map((s) => s.itemId); // prd 3.16.7
  return { coverId: first.itemId, slides, coverOptions };
}

/** Relax the trip median to local P40, retaining up to three viable candidates. */
function chapterFloor(
  tripFloor: number | null,
  candidates: ReadonlyArray<CarouselCandidate>,
): number | null {
  if (tripFloor === null) return null;
  const scores = candidates.map(coverScore).sort((a, b) => b - a);
  const own = strengthFloor(scores, 0.4) ?? tripFloor;
  return Math.max(0.3, Math.min(tripFloor, own, scores[CAROUSEL_MIN_SLIDES - 1] ?? own));
}

/**
 * Chapter with carousel (prd 3.7, prd 3.16.5, prd 3.18.2) and alternates (prd 3.7.5); `< 3`
 * photos → neither (prd 3.6.5). A chapter eligible for a carousel with fewer than 3 slides at or
 * above its `F_chapter(c)` (prd 3.18.2; the near-identical skip of prd 3.16.2 may also leave fewer)
 * or whose candidates were all filtered out (e.g. all `stranger`, prd 3.16.3) gets no carousel but
 * still lists its alternates.
 */
function fillChapter(ctx: Context, tripFloor: number | null, draft: ChapterDraft): Chapter {
  const { id, title, place, dateFrom, dateTo, itemIds, videoIds, part } = draft;
  const base = {
    id,
    title,
    place,
    dateFrom,
    dateTo,
    itemIds,
    videoIds,
    ...(part === undefined ? {} : { part }), // prd 3.22.6.7
  };
  if (!draft.hasCarousel) return { ...base, carousel: null, alternates: [] }; // prd 3.6.5
  const candidates = candidatesOf(ctx, draft.itemIds);
  const floor = chapterFloor(tripFloor, candidates); // prd 3.18.2
  const picked = selectChapterCarousel(candidates, ctx.carouselSize, floor);
  const carousel = toCarousel(
    ctx,
    id,
    picked.length < CAROUSEL_MIN_SLIDES ? [] : picked.map((c) => c.id), // prd 3.16.5, prd 3.18.2
  );
  const slideIds = new Set(carousel?.slides.map((s) => s.itemId) ?? []);
  const altIds = [
    ...draft.itemIds.filter((id) => !slideIds.has(id) && ctx.states.get(id)?.suspect !== true),
    ...draft.itemIds.flatMap((id) => ctx.dupsOf.get(id) ?? []),
  ];
  const alternates = rankAlternates(
    altIds.flatMap((id) => {
      const c = ctx.candidates.get(id);
      return c === undefined ? [] : [c];
    }),
  );
  return { ...base, carousel, alternates };
}

/**
 * Trip summary (prd 3.7b, prd 3.16.5), `null` with fewer than 2 chapter carousels (prd 3.7b.1,
 * counted after the chapter floor). Slides come from the photos at or above `floor` (`F_summary`),
 * else the top 3; alternates may be below the floor.
 */
function buildSummary(
  ctx: Context,
  floor: number | null,
  drafts: ReadonlyArray<ChapterDraft>,
  chapters: ReadonlyArray<Chapter>,
): TripSummary | null {
  if (chapters.filter((c) => c.carousel !== null).length < SUMMARY_MIN_CHAPTER_CAROUSELS)
    return null;
  const pool: SummaryCandidate[] = chapters.flatMap((ch, chapterIndex) =>
    candidatesOf(ctx, ch.itemIds).map((c) => ({ ...c, chapterIndex })),
  );
  const carousel = toCarousel(
    ctx,
    SUMMARY_KEY,
    selectSummaryCarousel(pool, ctx.carouselSize, floor).map((c) => c.id),
  );
  if (carousel === null) return null;
  const kept = chapters.flatMap((ch) =>
    ch.itemIds.flatMap((id) => {
      const c = ctx.candidates.get(id);
      return c !== undefined && ctx.states.get(id)?.suspect !== true ? [c] : [];
    }),
  );
  const slideIds = new Set(carousel.slides.map((s) => s.itemId));
  return { title: summaryTitle(drafts), carousel, alternates: summaryAlternates(kept, slideIds) };
}

function unique(ids: ReadonlyArray<string>): string[] {
  return [...new Set(ids)];
}

/** Excluded list: ingest exclusions first, then core's in capture order (prd 2.3). */
function excludedList(
  pre: ReadonlyArray<ExcludedItem>,
  states: ReadonlyArray<PhotoState>,
): ExcludedItem[] {
  const own = [...states]
    .sort((a, b) => compareCaptureOrder(a.photo, b.photo))
    .flatMap((s): ExcludedItem[] => {
      if (s.excluded === null) return [];
      if (s.excluded === 'near_duplicate' && s.duplicateOf !== null) {
        return [{ itemId: s.photo.id, reason: s.excluded, duplicateOf: s.duplicateOf }];
      }
      return [{ itemId: s.photo.id, reason: s.excluded } as ExcludedItem];
    });
  return [...pre, ...own];
}

function suspectList(states: ReadonlyArray<PhotoState>): SuspectItem[] {
  return [...states]
    .filter((s) => s.suspect)
    .sort((a, b) => compareCaptureOrder(a.photo, b.photo))
    .map((s) => ({ itemId: s.photo.id, reason: 'document' }));
}

/**
 * Builds the TripPlan (prd 2.3) from analysed items: P50 tile sharpness (prd 3.15.2) → quality (prd 3.5) → junk
 * and suspects (prd 3.3) → near-duplicates over dated kept photos (prd 3.4) → chapters
 * (prd 3.6) → trip members and strangers over the kept photos (prd 3.16.3) → quality floors
 * (prd 3.16.5; per-chapter `min(F_trip, P50(c))`, prd 3.18.2) → chapter carousels and alternates (prd 3.7, 3.8) → trip summary (prd 3.7b).
 * Slides are framed for `settings.format` (prd 3.22.3, default 4:5), echoed in `TripPlan.format`.
 * Slide colors are the auto-enhance defaults (prd 3.20: estimate + harmonization, on, strength 1);
 * `overrides.enhance` is applied by `applyOverrides`. `stranger` photos are no carousel
 * candidates but stay in the chapter and summary alternates.
 * Overrides applied here: `restored` (prd 3.11.3: the item is kept but is not a carousel
 * candidate — it lands in its chapter's alternates), `clearedSuspects` (regular kept photo) and
 * `confirmedSuspects` (→ `excluded` `document`). Videos join chapters, never carousels.
 * The seed only breaks exact MMR score ties.
 *
 * @throws AppError `E_INTERNAL` when the result violates the plan schema (programming error)
 */
function singlePlan(input: BuildPlanInput, duplicatePhase?: (active: boolean) => void): TripPlan {
  const items = analysedItems(input);
  const photos = items.filter((i): i is PhotoItem => i.kind === 'photo');
  const states = classifyPhotos(photos, input.overrides);
  duplicatePhase?.(true);
  const dups = markNearDuplicates(states, new Set(input.overrides.restored));
  duplicatePhase?.(false);
  const excludedIds = new Set(states.filter((s) => s.excluded !== null).map((s) => s.photo.id));
  const kept = items.filter((i) => !excludedIds.has(i.id));
  const drafts = nameChapters(
    segmentChapters(kept, { fallbackOffsetMin: input.fallbackOffsetMin }),
    {
      geo: input.geo,
    },
  );
  const { carouselSize, look, seed } = input.settings;
  const format = input.settings.format ?? SLIDE_FORMAT_DEFAULT; // prd 3.22.3
  const identities = keptIdentities(photos, excludedIds); // prd 3.16.3
  const ctx = buildContext(states, dups, identities, seed, carouselSize, format);
  const floors = tripFloors(ctx, drafts); // prd 3.16.5, prd 3.18.2
  const chapters = drafts.map((d) => fillChapter(ctx, floors.trip, d));
  return parseTripPlan({
    version: 1,
    seed,
    look,
    carouselSize,
    format,
    chapters,
    summary: buildSummary(ctx, floors.summary, drafts, chapters),
    excluded: excludedList(input.preExcluded, states),
    undated: unique(input.undated),
    suspects: suspectList(states),
  });
}

export const TRIP_GAP_DAYS = 30;

/** Partition once, before estimating sharpness, aesthetic ranks and identities. */
export function buildPlan(
  input: BuildPlanInput,
  duplicatePhase?: (active: boolean) => void,
): TripPlan {
  const items = analysedItems(input).sort(compareCaptureOrder);
  const groups: MediaItem[][] = [];
  let previous = -Infinity;
  for (const item of items) {
    const day = localDayNumber(toLocalWallMs(item, input.fallbackOffsetMin));
    if (day - previous >= TRIP_GAP_DAYS) groups.push([]);
    groups.at(-1)!.push(item);
    previous = day;
  }
  if (groups.length < 2) return singlePlan(input, duplicatePhase);
  const parts = groups.map((items) =>
    singlePlan({ ...input, items, preExcluded: [], undated: [] }, duplicatePhase),
  );
  const chapters = parts.flatMap((p) => p.chapters);
  const trips = parts.flatMap((p, i) => {
    if (!p.chapters.length) return [];
    const countries = new Map<string, number>();
    for (const c of p.chapters)
      if (c.place?.country)
        countries.set(c.place.country, (countries.get(c.place.country) ?? 0) + c.itemIds.length);
    const country = [...countries].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'Поездка';
    const date = new Date(toLocalWallMs(groups[i]![0]!, input.fallbackOffsetMin));
    const month =
      'январь февраль март апрель май июнь июль август сентябрь октябрь ноябрь декабрь'.split(' ')[
        date.getUTCMonth()
      ];
    const name = country + ' · ' + month + ' ' + date.getUTCFullYear();
    const only = p.chapters.find((c) => c.carousel);
    const summary =
      p.summary ??
      (only?.carousel
        ? {
            carousel: only.carousel,
            alternates: only.alternates
              .filter((id) => only.itemIds.includes(id))
              .slice(0, SUMMARY_ALTERNATES_MAX),
            title: name,
          }
        : null);
    return [
      {
        key: 'trip:' + groups[i]![0]!.id,
        name,
        chapterIds: p.chapters.map((c) => c.id),
        summary: summary ? { ...summary, title: 'Лучшее · ' + name } : null,
      },
    ];
  });
  const sources = trips.flatMap((t) => (t.summary ? [t.summary] : []));
  const base = parts[0]!;
  const ranked = Array.from({ length: base.carouselSize }, (_, i) =>
    sources.flatMap((s) => s.carousel.slides[i] ?? []),
  ).flat();
  const slides = ranked.slice(0, base.carouselSize);
  const selected = new Set(slides.map((s) => s.itemId));
  const candidates = [...ranked.map((s) => s.itemId), ...sources.flatMap((s) => s.alternates)];
  const summary =
    chapters.filter((c) => c.carousel).length >= 2 && slides.length
      ? {
          title: 'Лучшее за всё время',
          carousel: {
            slides,
            coverId: slides[0]!.itemId,
            coverOptions: slides.slice(0, COVER_OPTIONS_MAX).map((s) => s.itemId),
          },
          alternates: [...new Set(candidates)]
            .filter((id) => !selected.has(id))
            .slice(0, SUMMARY_ALTERNATES_MAX),
        }
      : null;
  return parseTripPlan({
    ...base,
    chapters,
    summary,
    ...(trips.length > 1 ? { trips } : {}),
    excluded: [...input.preExcluded, ...parts.flatMap((p) => p.excluded)],
    suspects: parts.flatMap((p) => p.suspects),
    undated: unique(input.undated),
  });
}
