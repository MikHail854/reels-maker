/**
 * Read model of the review screen (prd 3.22.6): the sidebar entries (the trip summary «Итоги
 * поездки» first when it exists, then the day groups of core `reviewGroups`), each with its
 * carousel rows in publication order — publication number (core `publicationOrder`, `null` for a
 * carousel excluded from saving), short title (core `shortTitle`) and the effective carousel.
 * Pure: the caller passes the effective plan, the overrides and the chapter start resolver.
 */
import {
  type Carousel,
  type ChapterStartWall,
  type PlanOverrides,
  publicationOrder,
  reviewGroups,
  type ReviewLayout,
  shortTitle,
  SUMMARY_KEY,
  SUMMARY_SHORT_TITLE,
  type TripPlan,
} from '@trip-pack/core';

import type { CarouselKey } from './edits';

/** One carousel of an entry (prd 3.22.6.4). */
export type RowModel = {
  /** Chapter id or `SUMMARY_KEY`. */
  readonly key: CarouselKey;
  /** Short title (prd 3.22.6.7). */
  readonly title: string;
  /** Publication number (`"00"`, `"01"`…, prd 3.22.6.6); null when excluded from saving. */
  readonly number: string | null;
  /** «Не сохранять» is on (prd 3.22.6.8). */
  readonly excluded: boolean;
  /** Effective carousel (overrides applied). */
  readonly carousel: Carousel;
};

/** A sidebar entry: the summary or a day group (prd 3.22.6.2–6.3). */
export type EntryModel = {
  /** Day group key (`day:<n>`) or `SUMMARY_KEY`. */
  readonly key: string;
  readonly kind: 'summary' | 'day';
  /** Day index n (prd 3.6.4); 0 for the summary. */
  readonly dayIndex: number;
  /** `День {n} · {d MMMM}`; null for the summary. */
  readonly label: string | null;
  /** Group title (places or `День {n}`) or «Итоги поездки». */
  readonly title: string;
  /** A chapter of the group has a place name, so `title` lists places (prd 3.22.6.3). */
  readonly hasPlace: boolean;
  /** Carousels in publication order. */
  readonly rows: ReadonlyArray<RowModel>;
  /** Chapters of the group (empty for the summary). */
  readonly chapterIds: ReadonlyArray<string>;
  /** Kept photos of the group (videos not counted, prd 3.22.6.10); 0 for the summary. */
  readonly photoCount: number;
};

/** Whole review read model. */
export type ReviewModel = {
  readonly layout: ReviewLayout;
  readonly entries: ReadonlyArray<EntryModel>;
  /** Day groups (summary not counted). */
  readonly groupCount: number;
  /** Carousels shown (summary included). */
  readonly carouselCount: number;
  /** Distinct photos on the slides of every shown carousel («лучших», prd 3.22.6.2). */
  readonly bestCount: number;
};

/**
 * Builds the review read model (prd 3.22.6.2–6.7) of the effective `plan` and `overrides`.
 *
 * @param startWall local wall time of each chapter start (`chapterStartWallResolver`)
 */
export function reviewModel(
  plan: TripPlan,
  overrides: PlanOverrides,
  startWall: ChapterStartWall,
): ReviewModel {
  const layout = reviewGroups(plan, overrides, startWall);
  const numbers = new Map(publicationOrder(plan, overrides, startWall).map((e) => [e.key, e]));
  const chapters = new Map(plan.chapters.map((c) => [c.id, c]));
  const row = (key: CarouselKey, carousel: Carousel, title: string): RowModel => ({
    key,
    title,
    number: numbers.get(key)?.number ?? null,
    excluded: overrides.carousels[key]?.excludedFromExport === true,
    carousel,
  });
  const entries: EntryModel[] = [];
  if (plan.summary !== null && layout.summaryKey !== null) {
    const title = shortTitle({ kind: 'summary' }, overrides.carousels[SUMMARY_KEY]);
    entries.push({
      key: SUMMARY_KEY,
      kind: 'summary',
      dayIndex: 0,
      label: null,
      title: SUMMARY_SHORT_TITLE,
      hasPlace: false,
      rows: [row(SUMMARY_KEY, plan.summary.carousel, title)],
      chapterIds: [],
      photoCount: 0,
    });
  }
  for (const group of layout.groups) {
    const rows = group.carouselKeys.flatMap((key) => {
      const chapter = chapters.get(key);
      if (chapter === undefined || chapter.carousel === null) return [];
      const target = { kind: 'chapter', chapter, dayIndex: group.dayIndex } as const;
      return [row(key, chapter.carousel, shortTitle(target, overrides.carousels[key]))];
    });
    entries.push({
      key: group.key,
      kind: 'day',
      dayIndex: group.dayIndex,
      label: group.label,
      title: group.title,
      hasPlace: group.chapterIds.some((id) => {
        const place = chapters.get(id)?.place;
        return (place?.name ?? place?.country ?? null) !== null; // core placeName (prd 3.6.4)
      }),
      rows,
      chapterIds: group.chapterIds,
      photoCount: group.photoCount,
    });
  }
  const allRows = entries.flatMap((e) => e.rows);
  const best = new Set(allRows.flatMap((r) => r.carousel.slides.map((s) => s.itemId)));
  return {
    layout,
    entries,
    groupCount: layout.groups.length,
    carouselCount: allRows.length,
    bestCount: best.size,
  };
}

/**
 * The entry shown in the main area (prd 3.22.6.4): the picked one while it exists, else the first
 * day group (the first entry when there is none).
 */
export function selectedEntry(
  entries: ReadonlyArray<EntryModel>,
  picked: string | null,
): EntryModel | null {
  const found = picked === null ? undefined : entries.find((e) => e.key === picked);
  return found ?? entries.find((e) => e.kind === 'day') ?? entries[0] ?? null;
}
