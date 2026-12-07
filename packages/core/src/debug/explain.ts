/**
 * Plan explanation (prd 3.14.1): per-photo role and score breakdown for the debug view.
 * Scores come from the same scorer {@link buildPlan} uses — no second copy of the formulas.
 */
import {
  analysedItems,
  type BuildPlanInput,
  photoScorer,
  type PhotoTerms,
} from '../plan/buildPlan';
import type { PhotoItem } from '../types/media';
import type { Carousel, ExcludeReason, TripPlan } from '../types/plan';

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

/**
 * Explains a plan built by `buildPlan(input)` (prd 3.14.1): one row per photo of
 * `input.items`, in item order (videos are skipped), with its role, chapter, exclusion and the
 * exact quality/cover/terms `buildPlan` used. Takes the whole {@link BuildPlanInput} (not just
 * items) so the sharpness references (P50 tile, P95) are computed over the same photo set as `buildPlan`.
 * Ingest-excluded photos are scored against that same reference.
 *
 * @param input the input `plan` was built from
 * @param plan the plan (overrides may have been applied; roles follow the given plan)
 */
export function explainPlan(input: BuildPlanInput, plan: TripPlan): DebugRow[] {
  const photos = input.items.filter((i): i is PhotoItem => i.kind === 'photo');
  const score = photoScorer(analysedItems(input).filter((i): i is PhotoItem => i.kind === 'photo'));
  const roles = planRoles(plan);
  const chapterOf = new Map(plan.chapters.flatMap((ch) => ch.itemIds.map((id) => [id, ch.id])));
  const excluded = new Map(plan.excluded.map((e) => [e.itemId, e]));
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
    };
  });
}
