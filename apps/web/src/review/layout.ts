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
  hasPlaceName,
  type PlanOverrides,
  publicationOrder,
  reviewGroups,
  type ReviewLayout,
  shortTitle,
  SUMMARY_KEY,
  SUMMARY_SHORT_TITLE,
  TRIP_GAP_DAYS,
  type TripPlan,
} from '@trip-pack/core';

import { FEATURES } from '../app/features';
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
  readonly tripHeading?: string;
  readonly tripKey?: string;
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
      title: plan.trips
        ? 'Лучшее за всё время'
        : layout.groups.some(
              (g, i) => i > 0 && g.dayIndex - layout.groups[i - 1]!.dayIndex >= TRIP_GAP_DAYS,
            )
          ? 'Общие итоги'
          : SUMMARY_SHORT_TITLE,
      hasPlace: false,
      rows: [row(SUMMARY_KEY, plan.summary.carousel, title)],
      chapterIds: [],
      photoCount: 0,
    });
  }

  const trips: (typeof layout.groups)[number][][] = [];
  for (const group of layout.groups) {
    const last = trips.at(-1);
    if (
      !last ||
      (plan.trips
        ? plan.trips.some((t) => group.chapterIds.includes(t.chapterIds[0]!))
        : group.dayIndex - last.at(-1)!.dayIndex >= TRIP_GAP_DAYS)
    )
      trips.push([group]);
    else last.push(group);
  }
  for (const trip of trips) {
    const countries = new Map<string, number>();
    for (const group of trip)
      for (const id of group.chapterIds) {
        const c = chapters.get(id);
        if (c?.place?.country)
          countries.set(c.place.country, (countries.get(c.place.country) ?? 0) + c.itemIds.length);
      }
    const country = [...countries].sort((a, b) => b[1] - a[1])[0]?.[0];
    const month = new Intl.DateTimeFormat('ru-RU', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(trip[0]!.dateWallMs);
    const local = plan.trips?.find((t) => trip[0]!.chapterIds.includes(t.chapterIds[0]!));
    const heading = local?.name ?? (country ?? 'Поездка') + ' · ' + month;
    if (local?.summary)
      entries.push({
        key: local.key,
        tripKey: local.key,
        kind: 'summary',
        dayIndex: 0,
        label: null,
        tripHeading: heading,
        title: 'Лучшее из поездки',
        hasPlace: false,
        rows: [row(local.key, local.summary.carousel, local.summary.title)],
        chapterIds: [],
        photoCount: 0,
      });
    for (const group of trip) {
      const dayIndex = trips.length > 1 ? group.dayIndex - trip[0]!.dayIndex + 1 : group.dayIndex;
      const day = 'День ' + dayIndex;

      const rows = group.carouselKeys.flatMap((key) => {
        const chapter = chapters.get(key);
        if (chapter === undefined || chapter.carousel === null) return [];
        const target = { kind: 'chapter', chapter, dayIndex } as const;
        return [row(key, chapter.carousel, shortTitle(target, overrides.carousels[key]))];
      });
      entries.push({
        key: group.key,
        kind: 'day',
        dayIndex,
        ...(local ? { tripKey: local.key } : {}),
        ...(!local?.summary && trips.length > 1 && group === trip[0]
          ? { tripHeading: heading }
          : {}),
        label: group.label.replace(/^День [0-9]+/, day),
        title: group.title.replace(/^День [0-9]+$/, day),
        hasPlace: hasPlaceName(group.chapterIds.flatMap((id) => chapters.get(id) ?? [])),
        rows,
        chapterIds: group.chapterIds,
        photoCount: group.photoCount,
      });
    }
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

/** Review sections that are not a single entry: every carousel of the trip, and the reels. */
export const SECTION_ALL = 'all';
export const SECTION_REELS = 'reels';

/**
 * What the main area shows (prd 3.22.6.4): the picked section or the picked entry's key while that
 * entry exists, else `SECTION_ALL` (also the view on open, right after the analysis). The reels
 * section exists only while `reelsEnabled` (`FEATURES.reels`).
 */
export function selectedView(
  entries: ReadonlyArray<EntryModel>,
  picked: string | null,
  reelsEnabled: boolean = FEATURES.reels,
): string {
  if (picked === SECTION_REELS) return reelsEnabled ? SECTION_REELS : SECTION_ALL;
  return entries.find((e) => e.key === picked)?.key ?? SECTION_ALL;
}
