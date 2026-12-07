/**
 * Carousel-level user edits on top of a generated plan (prd 2.3, prd 3.11.2). Item-level
 * overrides (`restored`, `clearedSuspects`, `confirmedSuspects`) change which items are kept and
 * are applied by `buildPlan`.
 */
import { buildSlide } from '../carousel/framing';
import { SUMMARY_ALTERNATES_MAX } from '../constants';
import type { MediaItem, PhotoItem } from '../types/media';
import {
  type Carousel,
  type CarouselOverride,
  type Chapter,
  parseTripPlan,
  type PlanOverrides,
  type Slide,
  SUMMARY_KEY,
  type TripPlan,
} from '../types/plan';

/** Result of {@link applyOverrides}. */
export type AppliedPlan = {
  /** The effective plan (zod-valid). */
  readonly plan: TripPlan;
  /** Carousel keys (chapter ids or `"summary"`) the user excluded from export (prd 3.11.2). */
  readonly skipCarousels: ReadonlyArray<string>;
};

type Edited = { readonly carousel: Carousel; readonly alternates: ReadonlyArray<string> };

/** Lookups shared by every carousel edit. */
type EditContext = {
  readonly photos: ReadonlyMap<string, PhotoItem>;
  /** True when `id` may become a slide of the edited carousel. */
  readonly allowed: (id: string) => boolean;
};

type Working = { slides: Slide[]; alternates: string[] };

/** `replaced`: old slide → new kept photo; the old one goes to the alternates front. */
function applyReplaced(w: Working, o: CarouselOverride, ctx: EditContext): void {
  for (const [from, to] of Object.entries(o.replaced ?? {})) {
    const index = w.slides.findIndex((s) => s.itemId === from);
    const photo = ctx.photos.get(to);
    if (index < 0 || photo === undefined || !ctx.allowed(to)) continue;
    if (w.slides.some((s) => s.itemId === to)) continue;
    w.slides[index] = buildSlide(photo);
    w.alternates = [from, ...w.alternates.filter((id) => id !== to)];
  }
}

/** `removed`: drops slides (never the last one); removed ids go to the alternates front. */
function applyRemoved(w: Working, o: CarouselOverride): void {
  const removed: string[] = [];
  for (const id of o.removed ?? []) {
    if (w.slides.length <= 1) break;
    const index = w.slides.findIndex((s) => s.itemId === id);
    if (index < 0) continue;
    w.slides.splice(index, 1);
    removed.push(id);
  }
  w.alternates = [...removed, ...w.alternates];
}

/** `slideOrder` (listed slides first, in that order; the rest keep their order), then `coverId`. */
function applyOrder(w: Working, o: CarouselOverride): void {
  const byId = new Map(w.slides.map((s) => [s.itemId, s]));
  const ordered = (o.slideOrder ?? []).flatMap((id) => {
    const s = byId.get(id);
    return s === undefined ? [] : [s];
  });
  const listed = new Set(ordered.map((s) => s.itemId));
  w.slides = [...ordered, ...w.slides.filter((s) => !listed.has(s.itemId))];
  const cover = o.coverId === undefined ? undefined : byId.get(o.coverId);
  if (cover !== undefined) w.slides = [cover, ...w.slides.filter((s) => s !== cover)];
}

/** `modes`: forced `crop` (framing window) or `fit` (full frame) per slide (prd 3.8). */
function applyModes(w: Working, o: CarouselOverride, ctx: EditContext): void {
  const modes = o.modes ?? {};
  w.slides = w.slides.map((s) => {
    const mode = modes[s.itemId];
    const photo = ctx.photos.get(s.itemId);
    return mode === undefined || photo === undefined ? s : buildSlide(photo, mode);
  });
}

/**
 * Edits one carousel in the order replaced → removed → slideOrder → coverId → modes. Stale ids
 * are ignored. Alternates never repeat a slide and are trimmed to `maxAlternates`.
 */
function editCarousel(
  carousel: Carousel,
  alternates: ReadonlyArray<string>,
  o: CarouselOverride,
  ctx: EditContext,
  maxAlternates: number,
): Edited {
  const w: Working = { slides: [...carousel.slides], alternates: [...alternates] };
  applyReplaced(w, o, ctx);
  applyRemoved(w, o);
  applyOrder(w, o);
  applyModes(w, o, ctx);
  const slideIds = new Set(w.slides.map((s) => s.itemId));
  const alts = [...new Set(w.alternates)].filter((id) => !slideIds.has(id));
  const coverId = w.slides[0]?.itemId ?? carousel.coverId;
  // prd 3.16.7: coverOptions record the automatic order and survive every edit.
  const edited = { coverId, slides: w.slides, coverOptions: carousel.coverOptions };
  return { carousel: edited, alternates: alts.slice(0, maxAlternates) };
}

function editChapter(chapter: Chapter, o: CarouselOverride | undefined, ctx: EditContext): Chapter {
  if (o === undefined) return chapter;
  const title = o.title ?? chapter.title;
  if (chapter.carousel === null) return { ...chapter, title }; // prd 3.6.5: no slides to edit
  const edited = editCarousel(chapter.carousel, chapter.alternates, o, ctx, Infinity);
  return { ...chapter, title, ...edited };
}

/**
 * Applies the carousel edits of `overrides` (prd 2.3, prd 3.11.2) to a plan from `buildPlan`.
 * Per carousel (chapter id or `"summary"`), in order:
 * 1. `replaced` — the new item must be a kept photo of that chapter (summary: of any chapter),
 *    not already a slide and not an uncleared suspect, else the entry is ignored; the replaced
 *    item moves to the alternates front, the new one leaves the alternates;
 * 2. `removed` — a removal that would empty the carousel is ignored; removed items go to the
 *    alternates front;
 * 3. `slideOrder` — listed slides first in that order, the others keep their relative order;
 * 4. `coverId` — a current slide moves to index 0;
 * 5. `modes` — forced `crop` (framing window, prd 3.8) or `fit` (full frame);
 * 6. `title`; `excludedFromExport: true` → the key is listed in `skipCarousels` (summary first,
 *    then chapters in plan order).
 * Chapters with `carousel = null` accept only the title. Overrides of chapters or items that no
 * longer exist are ignored (survival on regeneration, prd 2.3). Summary alternates stay ≤ 30.
 *
 * @param items the trip's items (slides of replaced / re-moded photos are built from them)
 * @throws AppError `E_INTERNAL` when the result violates the plan schema (programming error)
 */
export function applyOverrides(
  plan: TripPlan,
  overrides: PlanOverrides,
  items: ReadonlyArray<MediaItem>,
): AppliedPlan {
  const photos = new Map(
    items.filter((i): i is PhotoItem => i.kind === 'photo').map((p) => [p.id, p]),
  );
  const suspects = new Set(plan.suspects.map((s) => s.itemId));
  const keptPhotos = new Set(plan.chapters.flatMap((c) => c.itemIds));
  const edits = overrides.carousels;
  const chapters = plan.chapters.map((chapter) => {
    const own = new Set(chapter.itemIds);
    const allowed = (id: string): boolean => own.has(id) && !suspects.has(id);
    return editChapter(chapter, edits[chapter.id], { photos, allowed });
  });
  let summary = plan.summary;
  const so = edits[SUMMARY_KEY];
  if (summary !== null && so !== undefined) {
    const allowed = (id: string): boolean => keptPhotos.has(id) && !suspects.has(id);
    const ctx = { photos, allowed };
    const edited = editCarousel(
      summary.carousel,
      summary.alternates,
      so,
      ctx,
      SUMMARY_ALTERNATES_MAX,
    );
    summary = { title: so.title ?? summary.title, ...edited };
  }
  const keys = [...(plan.summary === null ? [] : [SUMMARY_KEY]), ...plan.chapters.map((c) => c.id)];
  const skipCarousels = keys.filter((key) => edits[key]?.excludedFromExport === true);
  return { plan: parseTripPlan({ ...plan, chapters, summary }), skipCarousels };
}
