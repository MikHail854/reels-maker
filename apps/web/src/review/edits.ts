/**
 * Pure override builders of the review screen (prd 2.3, prd 3.11.2, prd 3.11.6): each takes the
 * current {@link PlanOverrides} and returns the next one for `setOverrides`. They never mutate
 * the input and keep entries normalized so the applier (core `applyOverrides`) produces what the
 * user saw:
 * - a replacement chain collapses to its origin (`replaced[A] = B`, then B → C gives
 *   `replaced[A] = C`; choosing A back deletes the entry);
 * - every order change writes the full `slideOrder` and `coverId = slideOrder[0]` (prd 2.3: slide 0
 *   is the cover);
 * - photos are shown / hidden through two primitives (prd 3.19.4), {@link show} and {@link hide},
 *   correct whether or not an id is a generated slide (it may become one, or stop being one, after
 *   «Пересобрать»): `removed` lists hidden ids (a generated slide, an added one, or the origin of a
 *   removed replacement), `added` lists shown ids; the applier ignores a `removed` id that is not a
 *   slide and skips an `added` id that already is one. `added` never overlaps `removed` or the
 *   `replaced` targets (prd 3.19.1, the schema rejects such overrides).
 *
 * `order` arguments are the effective slide ids of that carousel (`carousel.slides` of the plan in
 * the store, overrides applied).
 */
import {
  CAROUSEL_SIZE_MAX,
  type CarouselOverride,
  type PlanOverrides,
  type SlideMode,
} from '@trip-pack/core';

/** Carousel override key: a chapter id or `SUMMARY_KEY` (prd 2.3). */
export type CarouselKey = string;

type Draft = {
  slideOrder?: string[];
  removed?: string[];
  added?: string[];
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
  if (c.added !== undefined) d.added = [...c.added];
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
  if (d.added !== undefined && d.added.length > 0) out.added = d.added;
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

/** Drops replacements to `itemId`: they would overlap `added` (prd 3.19.1). */
function dropReplacementsTo(d: Draft, itemId: string): void {
  for (const [from, to] of Object.entries(d.replaced ?? {})) {
    if (to === itemId && d.replaced !== undefined) delete d.replaced[from];
  }
}

/**
 * `show(id)` (prd 3.19.4): out of `removed`, no replacement targets it, appended to `added` (the
 * applier skips it when it is a generated slide anyway).
 */
function show(d: Draft, itemId: string): void {
  d.removed = without(d.removed, itemId);
  dropReplacementsTo(d, itemId);
  d.added = withAdded(d.added, itemId);
}

/**
 * `hide(id)` (prd 3.19.4): drops its mode; an added id leaves `added` and goes to `removed` (it
 * may also be a generated slide after a rebuild); a replacement drops its entry and its origin is
 * removed unless the origin is shown as an added slide; any other id goes to `removed`.
 */
function hide(d: Draft, itemId: string): void {
  if (d.modes !== undefined) delete d.modes[itemId];
  if ((d.added ?? []).includes(itemId)) {
    d.added = without(d.added, itemId);
    d.removed = withAdded(d.removed, itemId);
    return;
  }
  const origin = originOf(d, itemId);
  if (origin === itemId) {
    d.removed = withAdded(d.removed, itemId);
    return;
  }
  if (d.replaced !== undefined) delete d.replaced[origin];
  if (!(d.added ?? []).includes(origin)) d.removed = withAdded(d.removed, origin);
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
 * Removes a slide (prd 3.11.2) = {@link hide} (prd 3.19.4). Removing the last slide is ignored, as
 * in the applier (prd 2.3). A `restored` / `clearedSuspects` entry an added slide caused stays.
 */
export function removeSlide(
  o: PlanOverrides,
  key: CarouselKey,
  order: ReadonlyArray<string>,
  itemId: string,
): PlanOverrides {
  if (order.length <= 1 || !order.includes(itemId)) return o;
  return withCarousel(o, key, (d) => {
    hide(d, itemId);
    setOrder(
      d,
      order.filter((id) => id !== itemId),
    );
  });
}

/**
 * Replaces slide `from` with alternate `to` (prd 3.11.2), keeping the slide position.
 * `restore` = `to` is an excluded near-duplicate (prd 3.7.5): it is also written to `restored`,
 * otherwise the applier ignores the replacement (prd 2.3).
 * prd 3.19.4: a `to` in `removed` → {@link show}(to) + {@link hide}(from); an added `from` → its
 * `added` entry is rewritten in place (`added[i] = to`) and `from` goes to `removed`; otherwise the
 * replacement chain of prd 2.3.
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
      show(d, to);
      hide(d, from);
    } else if ((d.added ?? []).includes(from)) {
      dropReplacementsTo(d, to);
      const added = without(d.added, to); // a stale entry of `to` must not duplicate it
      added[added.indexOf(from)] = to; // prd 3.19.4: rewritten in place
      d.added = added;
      d.removed = withAdded(d.removed, from);
      if (d.modes !== undefined) delete d.modes[from];
    } else {
      if (d.added !== undefined) d.added = without(d.added, to); // stale entry (prd 3.19.1)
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

/**
 * How a picked photo becomes addable (prd 3.19.4): `kept` — already a kept photo; `restore` — an
 * excluded photo with a restorable reason (→ `restored`); `clearSuspect` — an uncleared or
 * confirmed suspect (→ `clearedSuspects`).
 */
export type AddHow = 'kept' | 'restore' | 'clearSuspect';

/**
 * Appends photo `itemId` to the carousel (prd 3.19.4) = {@link show}(itemId). Writes
 * `slideOrder = [...order, itemId]` and `coverId = order[0]` (prd 2.3). `how = "restore"` also
 * lists it in `restored`, `how = "clearSuspect"` moves it to `clearedSuspects`. Ignored (same
 * object) when the carousel already has `CAROUSEL_SIZE_MAX` = 20 slides or `itemId` is a slide.
 */
export function addSlide(
  o: PlanOverrides,
  key: CarouselKey,
  order: ReadonlyArray<string>,
  itemId: string,
  how: AddHow,
): PlanOverrides {
  if (order.length >= CAROUSEL_SIZE_MAX || order.includes(itemId)) return o; // prd 3.19.4
  const next = withCarousel(o, key, (d) => {
    show(d, itemId);
    setOrder(d, [...order, itemId]);
  });
  if (how === 'clearSuspect') return clearSuspect(next, itemId);
  if (how === 'restore' && !next.restored.includes(itemId)) {
    return { ...next, restored: [...next.restored, itemId] };
  }
  return next;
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
