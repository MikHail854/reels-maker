/**
 * Carousel-level user edits on top of a generated plan (prd 2.3, prd 3.11.2) and the auto-enhance
 * colors (prd 3.20.5). Item-level overrides (`restored`, `clearedSuspects`, `confirmedSuspects`)
 * change which items are kept and are applied by `buildPlan`.
 */
import { enhanceSlides } from '../carousel/enhance';
import { buildSlide } from '../carousel/framing';
import { CAROUSEL_SIZE_MAX, SUMMARY_ALTERNATES_MAX } from '../constants';
import type { MediaItem, PhotoItem } from '../types/media';
import {
  type Carousel,
  type CarouselOverride,
  type Chapter,
  type EnhanceOverride,
  parseTripPlan,
  type PlanOverrides,
  type Slide,
  SUMMARY_KEY,
  type TripPlan,
} from '../types/plan';
import type { SlideFormat } from '../types/request';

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
  /** The plan's slide format (prd 3.22.3): new and re-moded slides are framed for it. */
  readonly format: SlideFormat;
  /** True when `id` may replace a slide of the edited carousel (`replaced`). */
  readonly allowed: (id: string) => boolean;
  /** True when `id` may be appended as a slide (`added`): any kept, non-suspect photo (prd 3.19.2). */
  readonly addable: (id: string) => boolean;
};

type Working = { slides: Slide[]; alternates: string[] };

/** `replaced`: old slide → new kept photo; the old one goes to the alternates front. */
function applyReplaced(w: Working, o: CarouselOverride, ctx: EditContext): void {
  for (const [from, to] of Object.entries(o.replaced ?? {})) {
    const index = w.slides.findIndex((s) => s.itemId === from);
    const photo = ctx.photos.get(to);
    if (index < 0 || photo === undefined || !ctx.allowed(to)) continue;
    if (w.slides.some((s) => s.itemId === to)) continue;
    w.slides[index] = buildSlide(photo, { format: ctx.format });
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

/**
 * `added` (prd 3.19.2): appends `buildSlide(photo)` (automatic framing) in list order; skips ids
 * that are already slides, not photos, not addable, or when the carousel has
 * {@link CAROUSEL_SIZE_MAX} slides. An added id leaves the alternates.
 */
function applyAdded(w: Working, o: CarouselOverride, ctx: EditContext): void {
  for (const id of o.added ?? []) {
    if (w.slides.length >= CAROUSEL_SIZE_MAX) break;
    const photo = ctx.photos.get(id);
    if (photo === undefined || !ctx.addable(id)) continue;
    if (w.slides.some((s) => s.itemId === id)) continue;
    w.slides.push(buildSlide(photo, { format: ctx.format }));
    w.alternates = w.alternates.filter((a) => a !== id);
  }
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

/**
 * `modes`: forced `crop` (framing window) or `fit` (full frame) per slide (prd 3.8); ignored for
 * format `original`, whose slides are always the full frame (prd 3.22.3).
 */
function applyModes(w: Working, o: CarouselOverride, ctx: EditContext): void {
  if (ctx.format === 'original') return; // prd 3.22.3
  const modes = o.modes ?? {};
  w.slides = w.slides.map((s) => {
    const mode = modes[s.itemId];
    const photo = ctx.photos.get(s.itemId);
    return mode === undefined || photo === undefined
      ? s
      : buildSlide(photo, { format: ctx.format, mode });
  });
}

/**
 * Edits one carousel in the order replaced → removed → added → slideOrder → coverId → modes. Stale ids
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
  applyAdded(w, o, ctx);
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

/** Recomputes the colors of a carousel's slides (prd 3.20.3–3.20.5) for its edited slide set. */
function recolor(
  carousel: Carousel,
  key: string,
  photos: ReadonlyMap<string, PhotoItem>,
  enhance: EnhanceOverride | undefined,
): Carousel {
  return { ...carousel, slides: enhanceSlides(carousel.slides, key, photos, enhance) };
}

/**
 * Applies the carousel edits of `overrides` (prd 2.3, prd 3.11.2) to a plan from `buildPlan`.
 * Per carousel (chapter id or `"summary"`), in order:
 * 1. `replaced` — the new item must be a kept photo of that chapter (summary: of any chapter),
 *    not already a slide and not an uncleared suspect, else the entry is ignored; the replaced
 *    item moves to the alternates front, the new one leaves the alternates;
 * 2. `removed` — a removal that would empty the carousel is ignored; removed items go to the
 *    alternates front;
 * 3. `added` (prd 3.19.2) — in list order, a kept photo of the trip (any chapter, also for a
 *    chapter carousel) that is not already a slide and not an uncleared suspect is appended with
 *    automatic framing (prd 3.8) and leaves the alternates, while the carousel has fewer than
 *    `CAROUSEL_SIZE_MAX` = 20 slides; other entries are ignored. A photo of another chapter stays
 *    in its own chapter's `itemIds`; only the slide is shared;
 * 4. `slideOrder` — listed slides first in that order, the others keep their relative order;
 * 5. `coverId` — a current slide moves to index 0;
 * 6. `modes` — forced `crop` (framing window, prd 3.8) or `fit` (full frame); ignored when
 *    `plan.format` is `original` (prd 3.22.3);
 * 7. `title`; `excludedFromExport: true` → the key is listed in `skipCarousels` (summary first,
 *    then chapters in plan order).
 * Chapters with `carousel = null` accept only the title (`added` is ignored too, prd 3.19.2).
 * Replaced, added and re-moded slides are framed for `plan.format` (prd 3.22.3).
 * Overrides of chapters or items that no longer exist are ignored (survival on regeneration,
 * prd 2.3, prd 3.19.5). Summary alternates stay ≤ 30.
 * Afterwards every carousel's slide colors are recomputed from `items` (prd 3.20.5, so added and
 * replaced slides get colors too): per-photo estimate → harmonization over the edited slide set →
 * `overrides.enhance` on/off (item > carousel > trip > on) and strength. With no `enhance`
 * override the colors equal those of `buildPlan`.
 *
 * @param items the trip's items (slides of replaced / added / re-moded photos are built from them)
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
  const addable = (id: string): boolean => keptPhotos.has(id) && !suspects.has(id);
  const edits = overrides.carousels;
  const enhance = overrides.enhance; // prd 3.20.5
  const format = plan.format; // prd 3.22.3
  const chapters = plan.chapters.map((chapter) => {
    const own = new Set(chapter.itemIds);
    const allowed = (id: string): boolean => own.has(id) && !suspects.has(id);
    const edited = editChapter(chapter, edits[chapter.id], {
      photos,
      format,
      allowed,
      addable,
    });
    if (edited.carousel === null) return edited;
    return { ...edited, carousel: recolor(edited.carousel, chapter.id, photos, enhance) };
  });
  let summary = plan.summary;
  const so = edits[SUMMARY_KEY];
  if (summary !== null && so !== undefined) {
    // Summary: the replacement pool is any kept non-suspect photo (prd 3.7b.9), so allowed = addable.
    const ctx = { photos, format, allowed: addable, addable };
    const edited = editCarousel(
      summary.carousel,
      summary.alternates,
      so,
      ctx,
      SUMMARY_ALTERNATES_MAX,
    );
    summary = { title: so.title ?? summary.title, ...edited };
  }
  if (summary !== null) {
    summary = { ...summary, carousel: recolor(summary.carousel, SUMMARY_KEY, photos, enhance) };
  }
  const trips = plan.trips?.map((t) => {
    if (!t.summary) return t;
    const own = new Set(
      chapters.filter((c) => t.chapterIds.includes(c.id)).flatMap((c) => c.itemIds),
    );
    const allowed = (id: string) => own.has(id) && addable(id);
    const edit = edits[t.key];
    const result = edit
      ? editCarousel(
          t.summary.carousel,
          t.summary.alternates,
          edit,
          { photos, format, allowed, addable: allowed },
          SUMMARY_ALTERNATES_MAX,
        )
      : t.summary;
    return {
      ...t,
      summary: {
        title: edit?.title ?? t.summary.title,
        alternates: result.alternates,
        carousel: recolor(result.carousel, t.key, photos, enhance),
      },
    };
  });
  const keys = [
    ...(trips ?? []).filter((t) => t.summary).map((t) => t.key),
    ...(plan.summary === null ? [] : [SUMMARY_KEY]),
    ...plan.chapters.map((c) => c.id),
  ];
  const skipCarousels = keys.filter((key) => edits[key]?.excludedFromExport === true);
  return {
    plan: parseTripPlan({ ...plan, chapters, summary, ...(trips ? { trips } : {}) }),
    skipCarousels,
  };
}
