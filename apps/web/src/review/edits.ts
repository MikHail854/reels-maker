/**
 * Pure override builders of the review screen (prd 2.3, prd 3.11.2, prd 3.11.6): each takes the
 * current {@link PlanOverrides} and returns the next one for `setOverrides`. They never mutate
 * the input and keep entries normalized so the applier (core `applyOverrides`) produces what the
 * user saw:
 * - a replacement chain collapses to its origin (`replaced[A] = B`, then B → C gives
 *   `replaced[A] = C`; choosing A back deletes the entry);
 * - `removed` lists generated slides only (removing a replacement drops its entry and removes the
 *   origin instead);
 * - every order change writes the full `slideOrder` and `coverId = slideOrder[0]` (prd 2.3: slide 0
 *   is the cover).
 *
 * `order` arguments are the effective slide ids of that carousel (`carousel.slides` of the plan in
 * the store, overrides applied).
 */
import type { CarouselOverride, PlanOverrides, SlideMode } from '@trip-pack/core';

/** Carousel override key: a chapter id or `SUMMARY_KEY` (prd 2.3). */
export type CarouselKey = string;

type Draft = {
  slideOrder?: string[];
  removed?: string[];
  replaced?: Record<string, string>;
  coverId?: string;
  modes?: Record<string, SlideMode>;
  title?: string;
  excludedFromExport?: boolean;
};

function toDraft(c: CarouselOverride | undefined): Draft {
  const d: Draft = {};
  if (c === undefined) return d;
  if (c.slideOrder !== undefined) d.slideOrder = [...c.slideOrder];
  if (c.removed !== undefined) d.removed = [...c.removed];
  if (c.replaced !== undefined) d.replaced = { ...c.replaced };
  if (c.coverId !== undefined) d.coverId = c.coverId;
  if (c.modes !== undefined) d.modes = { ...c.modes };
  if (c.title !== undefined) d.title = c.title;
  if (c.excludedFromExport !== undefined) d.excludedFromExport = c.excludedFromExport;
  return d;
}

/** Drops empty fields; `null` when nothing is left. */
function pruned(d: Draft): CarouselOverride | null {
  const out: Draft = {};
  if (d.slideOrder !== undefined && d.slideOrder.length > 0) out.slideOrder = d.slideOrder;
  if (d.removed !== undefined && d.removed.length > 0) out.removed = d.removed;
  if (d.replaced !== undefined && Object.keys(d.replaced).length > 0) out.replaced = d.replaced;
  if (d.coverId !== undefined) out.coverId = d.coverId;
  if (d.modes !== undefined && Object.keys(d.modes).length > 0) out.modes = d.modes;
  if (d.title !== undefined) out.title = d.title;
  if (d.excludedFromExport === true) out.excludedFromExport = true;
  return Object.keys(out).length === 0 ? null : out;
}

function withCarousel(o: PlanOverrides, key: CarouselKey, edit: (d: Draft) => void): PlanOverrides {
  const draft = toDraft(o.carousels[key]);
  edit(draft);
  const next = pruned(draft);
  const carousels: Record<string, CarouselOverride> = { ...o.carousels };
  if (next === null) delete carousels[key];
  else carousels[key] = next;
  return { ...o, carousels };
}

function setOrder(d: Draft, order: ReadonlyArray<string>): void {
  d.slideOrder = [...order];
  const cover = order[0];
  if (cover === undefined) delete d.coverId;
  else d.coverId = cover;
}

function without<T>(list: ReadonlyArray<T> | undefined, value: T): T[] {
  return (list ?? []).filter((v) => v !== value);
}

function withAdded(list: ReadonlyArray<string> | undefined, value: string): string[] {
  const base = list ?? [];
  return base.includes(value) ? [...base] : [...base, value];
}

/** Origin of a current slide: the generated slide it replaced, else itself. */
function originOf(d: Draft, itemId: string): string {
  const entry = Object.entries(d.replaced ?? {}).find(([, to]) => to === itemId);
  return entry === undefined ? itemId : entry[0];
}

/** Takes a current slide out: a replacement drops its entry and its origin is removed. */
function takeOut(d: Draft, itemId: string): void {
  const origin = originOf(d, itemId);
  if (origin !== itemId && d.replaced !== undefined) delete d.replaced[origin];
  d.removed = withAdded(d.removed, origin);
  if (d.modes !== undefined) delete d.modes[itemId];
}

/**
 * Moves the slide at `from` to index `to` (drag or the left/right buttons, prd 3.11.2). Index 0 is
 * the cover. Out-of-range or no-op moves return `o` unchanged.
 */
export function moveSlide(
  o: PlanOverrides,
  key: CarouselKey,
  order: ReadonlyArray<string>,
  from: number,
  to: number,
): PlanOverrides {
  if (from === to || from < 0 || to < 0 || from >= order.length || to >= order.length) return o;
  const next = [...order];
  const [moved] = next.splice(from, 1);
  if (moved === undefined) return o;
  next.splice(to, 0, moved);
  return withCarousel(o, key, (d) => {
    setOrder(d, next);
  });
}

/** Makes `itemId` the cover (slide 0, prd 2.3); the other slides keep their order. */
export function setCover(
  o: PlanOverrides,
  key: CarouselKey,
  order: ReadonlyArray<string>,
  itemId: string,
): PlanOverrides {
  if (!order.includes(itemId) || order[0] === itemId) return o;
  return withCarousel(o, key, (d) => {
    setOrder(d, [itemId, ...order.filter((id) => id !== itemId)]);
  });
}

/**
 * Removes a slide (prd 3.11.2). Removing the last slide is ignored, as in the applier (prd 2.3).
 */
export function removeSlide(
  o: PlanOverrides,
  key: CarouselKey,
  order: ReadonlyArray<string>,
  itemId: string,
): PlanOverrides {
  if (order.length <= 1 || !order.includes(itemId)) return o;
  return withCarousel(o, key, (d) => {
    takeOut(d, itemId);
    setOrder(
      d,
      order.filter((id) => id !== itemId),
    );
  });
}

/**
 * Replaces slide `from` with alternate `to` (prd 3.11.2), keeping the slide position.
 * `restore` = `to` is an excluded near-duplicate (prd 3.7.5): it is also written to `restored`,
 * otherwise the applier ignores the replacement (prd 2.3). A `to` that is a removed generated
 * slide is un-removed instead of chained.
 * Reverting such a replacement (replacing back) keeps the photo in `restored`: it stays a kept
 * photo instead of returning to the Excluded bin (intentional).
 */
export function replaceSlide(
  o: PlanOverrides,
  key: CarouselKey,
  order: ReadonlyArray<string>,
  from: string,
  to: string,
  restore: boolean,
): PlanOverrides {
  if (from === to || !order.includes(from) || order.includes(to)) return o;
  const next = withCarousel(o, key, (d) => {
    if ((d.removed ?? []).includes(to)) {
      d.removed = without(d.removed, to); // a removed generated slide comes back
      takeOut(d, from);
    } else {
      const origin = originOf(d, from);
      d.replaced ??= {};
      // Re-insert at the end: the applier walks entries in insertion order, so a `to` that was
      // itself replaced away (`replaced[to] = W`) must leave the slides before it comes back.
      delete d.replaced[origin];
      if (origin !== to) d.replaced[origin] = to;
      if (d.modes !== undefined) delete d.modes[from];
    }
    setOrder(
      d,
      order.map((id) => (id === from ? to : id)),
    );
  });
  if (!restore || next.restored.includes(to)) return next;
  return { ...next, restored: [...next.restored, to] };
}

/** Forces `crop` or `fit` for a slide (prd 3.8, prd 3.11.2). */
export function setSlideMode(
  o: PlanOverrides,
  key: CarouselKey,
  itemId: string,
  mode: SlideMode,
): PlanOverrides {
  return withCarousel(o, key, (d) => {
    d.modes = { ...d.modes, [itemId]: mode };
  });
}

/** Renames a chapter / the summary (prd 3.11.2); a blank title restores the generated one. */
export function setTitle(o: PlanOverrides, key: CarouselKey, title: string): PlanOverrides {
  const trimmed = title.trim();
  return withCarousel(o, key, (d) => {
    if (trimmed === '') delete d.title;
    else d.title = trimmed;
  });
}

/** Excludes a carousel from export or brings it back (prd 2.3, prd 3.11.1–2). */
export function setExcludedFromExport(
  o: PlanOverrides,
  key: CarouselKey,
  excluded: boolean,
): PlanOverrides {
  return withCarousel(o, key, (d) => {
    if (excluded) d.excludedFromExport = true;
    else delete d.excludedFromExport;
  });
}

/** «Это документ — исключить» / «Исключить все» (prd 3.11.6): → `confirmedSuspects`. */
export function confirmSuspects(o: PlanOverrides, ids: ReadonlyArray<string>): PlanOverrides {
  if (ids.length === 0) return o;
  const set = new Set(ids);
  return {
    ...o,
    confirmedSuspects: [...new Set([...o.confirmedSuspects, ...ids])],
    clearedSuspects: o.clearedSuspects.filter((id) => !set.has(id)),
  };
}

/** «Оставить» (prd 3.11.6): → `clearedSuspects` (a regular kept photo from now on). */
export function clearSuspect(o: PlanOverrides, id: string): PlanOverrides {
  if (o.clearedSuspects.includes(id)) return o;
  return {
    ...o,
    clearedSuspects: [...o.clearedSuspects, id],
    confirmedSuspects: o.confirmedSuspects.filter((c) => c !== id),
  };
}
