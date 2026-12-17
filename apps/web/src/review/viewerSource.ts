/**
 * Which list the full-screen preview browses (prd 3.11.5: neighbours of the same list). The review
 * screen keeps only this descriptor and derives the ids from the current plan, so edits made in
 * the preview (remove, replace…) are reflected at once.
 */
import { type Carousel, SUMMARY_KEY, type TripPlan } from '@trip-pack/core';

import type { AddTab } from './addCandidates';
import { chapterSuspects } from './chapterInfo';
import type { CarouselKey } from './edits';

/** A list of photos of the plan on the review screen. */
export type PlanSource =
  | { readonly kind: 'slides'; readonly key: CarouselKey }
  | { readonly kind: 'alternates'; readonly key: CarouselKey; readonly from: string }
  | { readonly kind: 'photos'; readonly key: CarouselKey }
  | { readonly kind: 'suspects'; readonly key: CarouselKey };

/**
 * A list of the «Добавить фото» picker (prd 3.19.3): its ids come from `candidatesOf`
 * (addCandidates.ts), which also needs the trip items and overrides.
 */
export type AddSource = { readonly kind: 'add'; readonly key: CarouselKey; readonly tab: AddTab };

/** A list of photos on the review screen. */
export type ViewerSource = PlanSource | AddSource;

type Editable = { readonly carousel: Carousel | null; readonly alternates: ReadonlyArray<string> };

/** The carousel and alternates of a chapter id or `SUMMARY_KEY`; null when it does not exist. */
export function editableOf(
  plan: Pick<TripPlan, 'chapters' | 'trips' | 'summary'>,
  key: CarouselKey,
): Editable | null {
  if (key === SUMMARY_KEY) return plan.summary;
  return (
    plan.trips?.find((t) => t.key === key)?.summary ??
    plan.chapters.find((c) => c.id === key) ??
    null
  );
}

/** Item ids of a list in display order; empty when the list no longer exists. */
export function listOf(
  plan: Pick<TripPlan, 'chapters' | 'trips' | 'summary' | 'suspects'>,
  source: PlanSource,
): ReadonlyArray<string> {
  if (source.kind === 'slides') {
    return editableOf(plan, source.key)?.carousel?.slides.map((s) => s.itemId) ?? [];
  }
  if (source.kind === 'alternates') return editableOf(plan, source.key)?.alternates ?? [];
  const chapter = plan.chapters.find((c) => c.id === source.key);
  if (chapter === undefined) return [];
  return source.kind === 'photos' ? chapter.itemIds : chapterSuspects(chapter, plan);
}
