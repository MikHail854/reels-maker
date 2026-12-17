/**
 * Candidate lists of the «Добавить фото» picker (prd 3.19.3). Pure — the drawer only renders them.
 * - «Запасные»: the carousel's alternates (chapter: prd 3.7.5; summary: prd 3.7b.9), same order and
 *   badges as the replace drawer;
 * - «Все фото поездки»: every kept photo that is not a slide of this carousel, grouped by chapter in
 *   plan order (chronological inside), uncleared suspects with a badge; then the excluded photos
 *   with a restorable reason (prd 2.3) and the reason as a badge. Videos and non-restorable
 *   exclusions are never listed.
 * Each candidate carries the {@link AddHow} that makes the applier accept it (prd 3.19.4).
 */
import type { ExcludeReason, MediaItem, PlanOverrides, TripPlan } from '@trip-pack/core';

import { RESTORABLE_REASONS } from '../excluded/groups';
import type { AddHow, CarouselKey } from './edits';
import { editableOf } from './viewerSource';

/** Picker tab (prd 3.19.3): «Запасные» or «Все фото поездки». */
export type AddTab = 'alternates' | 'all';

/** Badge of a candidate thumbnail. */
export type CandidateBadge =
  | { readonly kind: 'nearDuplicate' }
  | { readonly kind: 'suspect' }
  | { readonly kind: 'excluded'; readonly reason: ExcludeReason };

/** One photo the user may add. */
export type AddCandidate = {
  readonly itemId: string;
  readonly how: AddHow;
  readonly badge: CandidateBadge | null;
};

/** A group of the «Все фото поездки» tab: a chapter (its title) or the excluded photos. */
export type CandidateGroup =
  | {
      readonly kind: 'chapter';
      readonly id: string;
      readonly title: string;
      readonly candidates: ReadonlyArray<AddCandidate>;
    }
  | { readonly kind: 'excluded'; readonly candidates: ReadonlyArray<AddCandidate> };

/** What the candidate lists are derived from (the applied plan of the store). */
export type AddContext = {
  readonly plan: Pick<TripPlan, 'chapters' | 'trips' | 'summary' | 'suspects' | 'excluded'>;
  /** Trip items by id (photo / video kind, capture time). */
  readonly items: ReadonlyMap<string, Pick<MediaItem, 'kind' | 'capturedAt'>>;
  readonly overrides: Pick<PlanOverrides, 'confirmedSuspects'>;
};

/** Current slide ids of the carousel `key` (empty when it has none). */
function slideSet(ctx: AddContext, key: CarouselKey): ReadonlySet<string> {
  return new Set(editableOf(ctx.plan, key)?.carousel?.slides.map((s) => s.itemId) ?? []);
}

function isPhoto(ctx: AddContext, id: string): boolean {
  return ctx.items.get(id)?.kind === 'photo';
}

/**
 * How an excluded photo is brought back (mirrors `restoreOverrides`, prd 3.11.3): a confirmed
 * suspect (`document`) is cleared, any other restorable reason is restored.
 */
function excludedHow(ctx: AddContext, id: string, reason: ExcludeReason): AddHow {
  return reason === 'document' && ctx.overrides.confirmedSuspects.includes(id)
    ? 'clearSuspect'
    : 'restore';
}

/** Restorable excluded photos (prd 2.3), by id → reason. */
function restorableExcluded(ctx: AddContext): ReadonlyMap<string, ExcludeReason> {
  return new Map(
    ctx.plan.excluded
      .filter((e) => RESTORABLE_REASONS.has(e.reason) && isPhoto(ctx, e.itemId))
      .map((e) => [e.itemId, e.reason]),
  );
}

/**
 * «Запасные» (prd 3.19.3): the carousel's alternates in their order; an excluded near-duplicate is
 * badged and restored on add, an uncleared suspect (if any) is badged and cleared on add.
 */
export function alternateCandidates(ctx: AddContext, key: CarouselKey): AddCandidate[] {
  const editable = editableOf(ctx.plan, key);
  if (editable === null || editable.carousel === null) return [];
  const slides = slideSet(ctx, key);
  const suspects = new Set(ctx.plan.suspects.map((s) => s.itemId));
  const excluded = restorableExcluded(ctx);
  const excludedIds = new Set(ctx.plan.excluded.map((e) => e.itemId));
  return editable.alternates
    .filter((id) => !slides.has(id) && isPhoto(ctx, id))
    .flatMap((id): AddCandidate[] => {
      const reason = excluded.get(id);
      if (reason !== undefined) {
        const badge: CandidateBadge =
          reason === 'near_duplicate' ? { kind: 'nearDuplicate' } : { kind: 'excluded', reason };
        return [{ itemId: id, how: excludedHow(ctx, id, reason), badge }];
      }
      if (excludedIds.has(id)) return []; // not restorable
      if (suspects.has(id))
        return [{ itemId: id, how: 'clearSuspect', badge: { kind: 'suspect' } }];
      return [{ itemId: id, how: 'kept', badge: null }];
    });
}

/** Chapter groups of «Все фото поездки»: kept photos (+ uncleared suspects), not slides. */
function chapterGroups(ctx: AddContext, slides: ReadonlySet<string>): CandidateGroup[] {
  const suspects = new Set(ctx.plan.suspects.map((s) => s.itemId));
  return ctx.plan.chapters.flatMap((c): CandidateGroup[] => {
    // `itemIds` are the chapter's kept photos in chronological order (prd 2.3).
    const candidates = c.itemIds
      .filter((id) => !slides.has(id) && isPhoto(ctx, id))
      .map((id): AddCandidate =>
        suspects.has(id)
          ? { itemId: id, how: 'clearSuspect', badge: { kind: 'suspect' } }
          : { itemId: id, how: 'kept', badge: null },
      );
    return candidates.length === 0
      ? []
      : [{ kind: 'chapter', id: c.id, title: c.title, candidates }];
  });
}

/**
 * «Все фото поездки» (prd 3.19.3): chapters in plan order (photos chronological), then the group
 * «Исключённые» — restorable excluded photos in capture order, badged with their reason. Empty
 * groups are omitted.
 */
export function tripCandidates(ctx: AddContext, key: CarouselKey): CandidateGroup[] {
  if ((editableOf(ctx.plan, key)?.carousel ?? null) === null) return [];
  const slides = slideSet(ctx, key);
  const at = (id: string): number => ctx.items.get(id)?.capturedAt ?? 0;
  const excluded = [...restorableExcluded(ctx)]
    .filter(([id]) => !slides.has(id))
    .sort(([a], [b]) => at(a) - at(b))
    .map(([id, reason]): AddCandidate => ({
      itemId: id,
      how: excludedHow(ctx, id, reason),
      badge: { kind: 'excluded', reason },
    }));
  const groups = chapterGroups(ctx, slides);
  const local = ctx.plan.trips?.find((t) => t.key === key);
  if (local) return groups.filter((g) => g.kind === 'chapter' && local.chapterIds.includes(g.id));
  return excluded.length === 0 ? groups : [...groups, { kind: 'excluded', candidates: excluded }];
}

/** Candidates of `tab` as one list (the preview browses it, prd 3.11.5). */
export function candidatesOf(ctx: AddContext, key: CarouselKey, tab: AddTab): AddCandidate[] {
  return tab === 'alternates'
    ? alternateCandidates(ctx, key)
    : tripCandidates(ctx, key).flatMap((g) => g.candidates);
}
