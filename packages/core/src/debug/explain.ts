/**
 * Plan explanation (prd 3.14.1): per-photo role and score breakdown for the debug view.
 * Scores come from the same scorer {@link buildPlan} uses — no second copy of the formulas.
 */
import {
  analysedItems,
  type BuildPlanInput,
  keptIdentities,
  photoScorer,
  type PhotoTerms,
} from '../plan/buildPlan';
import type { PhotoIdentity } from '../quality/identity';
import type { PhotoItem } from '../types/media';
import {
  type Carousel,
  type ExcludeReason,
  type SlideColor,
  SUMMARY_KEY,
  type TripPlan,
} from '../types/plan';

/** Decimals kept per embedding component in debug rows (dump size; prd 3.16.1 cosines stay ±1e-3). */
export const DEBUG_EMBEDDING_DECIMALS = 4;

/** Role of a photo in the plan (prd 3.14.1); a cover is slide 0 of its carousel. */
export type DebugRole =
  | 'summary_cover'
  | 'summary_slide'
  | 'chapter_cover'
  | 'chapter_slide'
  | 'alternate'
  | 'kept'
  | 'suspect'
  | 'excluded'
  | 'undated';

/**
 * One detected face of a debug row (prd 3.16.3), aligned with `Faces.boxes`. Never carries the
 * identity vector (biometric data).
 */
export type DebugFace = {
  /** Normalised box `[x, y, w, h]` as stored (0..1). */
  readonly box: readonly [number, number, number, number];
  /** Identity cluster id (stable per input), `null` without identity or for excluded photos. */
  readonly cluster: number | null;
  /** The cluster is a trip member (prd 3.16.3). */
  readonly member: boolean;
};

/** One photo of the explained plan (prd 3.14.1). */
export type DebugRow = {
  readonly itemId: string;
  readonly relativePath: string;
  /** Chapter containing the item, `null` when none (excluded items). */
  readonly chapterId: string | null;
  readonly role: DebugRole;
  readonly excludeReason: ExcludeReason | null;
  readonly duplicateOf: string | null;
  /** Quality 0..1 as used by `buildPlan` (prd 3.5). */
  readonly quality: number;
  /** Cover score 0..1 as used by `buildPlan` (prd 3.7.2). */
  readonly cover: number;
  readonly terms: PhotoTerms;
  /** Capture time, epoch ms (`MediaItem.capturedAt`; file time for undated photos). prd 3.16.1 */
  readonly capturedAt: number;
  /**
   * CLIP image embedding as stored (L2-normalised), rounded to {@link DEBUG_EMBEDDING_DECIMALS}
   * decimals; `null` without features/embedding. For scene siblings and slide similarity in the
   * eval (prd 3.16.1). Never face identity vectors.
   */
  readonly embedding: ReadonlyArray<number> | null;
  /** Detected faces with their identity cluster (prd 3.16.3); `[]` without features/faces. */
  readonly faces: ReadonlyArray<DebugFace>;
};

/** One carousel of the plan in slide order (prd 3.16.1: per-carousel eval checks). */
export type DebugCarousel = {
  /** `SUMMARY_KEY` for the trip summary, else the chapter id. */
  readonly key: string;
  /** Chapter of the carousel; `null` for the summary. */
  readonly chapterId: string | null;
  /** Slide item ids, slide 0 = cover. */
  readonly itemIds: ReadonlyArray<string>;
  /** Slide colors in slide order (prd 3.20.2; eval of prd 3.20.8). */
  readonly colors: ReadonlyArray<SlideColor>;
};

/** Role per item id; the first role set wins (see {@link planRoles}). */
type Roles = Map<string, DebugRole>;

function setRole(roles: Roles, id: string, role: DebugRole): void {
  if (!roles.has(id)) roles.set(id, role);
}

function addCarousel(roles: Roles, carousel: Carousel | null, prefix: 'summary' | 'chapter') {
  carousel?.slides.forEach((s, i) => {
    setRole(roles, s.itemId, i === 0 ? `${prefix}_cover` : `${prefix}_slide`);
  });
}

/**
 * Roles from the plan lists. Precedence: excluded > summary_cover > summary_slide >
 * chapter_cover > chapter_slide > suspect > undated > alternate > kept. Excluded wins because
 * excluded near-duplicates are listed among chapter alternates (prd 3.7.5).
 */
function planRoles(plan: TripPlan): Roles {
  const roles: Roles = new Map();
  for (const e of plan.excluded) setRole(roles, e.itemId, 'excluded');
  addCarousel(roles, plan.summary?.carousel ?? null, 'summary');
  for (const ch of plan.chapters) addCarousel(roles, ch.carousel, 'chapter');
  for (const s of plan.suspects) setRole(roles, s.itemId, 'suspect');
  for (const id of plan.undated) setRole(roles, id, 'undated');
  for (const id of plan.chapters.flatMap((ch) => ch.alternates)) setRole(roles, id, 'alternate');
  for (const id of plan.summary?.alternates ?? []) setRole(roles, id, 'alternate');
  return roles;
}

function roundEmbedding(e: Float32Array | null): number[] | null {
  if (e === null) return null;
  const scale = 10 ** DEBUG_EMBEDDING_DECIMALS;
  // `|| 0` turns -0 into 0 so the rows survive a JSON round trip unchanged.
  return Array.from(e, (v) => Math.round(v * scale) / scale || 0);
}

function debugFaces(photo: PhotoItem, identity: PhotoIdentity | null): DebugFace[] {
  const boxes = photo.features?.faces?.boxes ?? [];
  return boxes.map((b, i) => {
    const f = identity?.faces[i];
    return { box: [b.x, b.y, b.w, b.h], cluster: f?.cluster ?? null, member: f?.member ?? false };
  });
}

/**
 * Carousels of `plan` in slide order (prd 3.16.1): the summary first (when present), then every
 * chapter that has a carousel, in chapter order.
 *
 * @param plan the plan (overrides may have been applied)
 */
export function explainCarousels(plan: TripPlan): DebugCarousel[] {
  const row = (key: string, chapterId: string | null, c: Carousel): DebugCarousel => ({
    key,
    chapterId,
    itemIds: c.slides.map((s) => s.itemId),
    colors: c.slides.map((s) => s.color),
  });
  const summary = plan.summary === null ? [] : [row(SUMMARY_KEY, null, plan.summary.carousel)];
  return [
    ...summary,
    ...plan.chapters.flatMap((ch) =>
      ch.carousel === null ? [] : [row(ch.id, ch.id, ch.carousel)],
    ),
  ];
}

/**
 * Explains a plan built by `buildPlan(input)` (prd 3.14.1): one row per photo of
 * `input.items`, in item order (videos are skipped), with its role, chapter, exclusion and the
 * exact quality/cover/terms `buildPlan` used. Takes the whole {@link BuildPlanInput} (not just
 * items) so the sharpness references (P50 tile, P95) are computed over the same photo set as `buildPlan`.
 * Ingest-excluded photos are scored against that same reference. Rows also carry the capture time
 * and the rounded CLIP embedding for the scene-recall eval (prd 3.16.1), and the faces with their
 * identity clusters (prd 3.16.3; clustered over the plan's kept photos like `buildPlan`, identity
 * vectors themselves are never included).
 *
 * @param input the input `plan` was built from
 * @param plan the plan (overrides may have been applied; roles follow the given plan)
 */
export function explainPlan(input: BuildPlanInput, plan: TripPlan): DebugRow[] {
  const photos = input.items.filter((i): i is PhotoItem => i.kind === 'photo');
  const analysed = analysedItems(input).filter((i): i is PhotoItem => i.kind === 'photo');
  const excluded = new Map(plan.excluded.map((e) => [e.itemId, e]));
  const identities = keptIdentities(analysed, new Set(excluded.keys())); // prd 3.16.3
  const score = photoScorer(analysed, identities);
  const roles = planRoles(plan);
  const chapterOf = new Map(plan.chapters.flatMap((ch) => ch.itemIds.map((id) => [id, ch.id])));
  return photos.map((photo) => {
    const e = excluded.get(photo.id);
    return {
      itemId: photo.id,
      relativePath: photo.relativePath,
      chapterId: chapterOf.get(photo.id) ?? null,
      role: roles.get(photo.id) ?? 'kept',
      excludeReason: e?.reason ?? null,
      duplicateOf: e !== undefined && 'duplicateOf' in e ? e.duplicateOf : null,
      ...score(photo),
      capturedAt: photo.capturedAt,
      embedding: roundEmbedding(photo.features?.embedding ?? null),
      faces: debugFaces(photo, identities.byId.get(photo.id) ?? null),
    };
  });
}
