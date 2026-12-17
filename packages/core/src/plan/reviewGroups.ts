/**
 * Review day groups, publication order and carousel titles (prd 3.22.6.3, 3.22.6.6, 3.22.6.7).
 * Pure: the plan carries epoch-ms dates only, so the local wall time of each chapter start is
 * injected by the caller ({@link ChapterStartWall}, see {@link chapterStartWallResolver}).
 *
 * The trip summary is not a day group: {@link ReviewLayout.summaryKey} is {@link SUMMARY_KEY}
 * when `plan.summary` exists (the UI shows it as the first entry «Итоги поездки»), and
 * {@link publicationOrder} lists it first with number `00` and `groupKey` {@link SUMMARY_KEY}.
 */
import { formatRuDateRange, placeName, tripDayIndex } from '../chapters/naming';
import { SUMMARY_TITLE_PREFIX } from '../carousel/summary';
import {
  type CaptureTime,
  localDayNumber,
  type OffsetResolver,
  toLocalWallMs,
} from '../time/localWall';
import {
  type CarouselOverride,
  type Chapter,
  type PlanOverrides,
  SUMMARY_KEY,
  type TripPlan,
} from '../types/plan';

/** Milliseconds per day. */
const MS_PER_DAY = 86_400_000;
/** Distinct place names shown in a group title before « и ещё {k}» (prd 3.22.6.3). */
export const GROUP_TITLE_MAX_PLACES = 2;
/** Minimum width of a publication number (`01`, prd 3.22.6.6). */
export const PUBLICATION_NUMBER_MIN_WIDTH = 2;
/** Publication number of the trip summary before padding: `00` (prd 3.22.6.6). */
export const SUMMARY_PUBLICATION_NUMBER = 0;
/** Short / full title of the trip summary (prd 3.22.6.7, prd 3.22.7.3). */
export const SUMMARY_SHORT_TITLE = SUMMARY_TITLE_PREFIX;
/** Prefix of a day group key: `day:<local day number>`. */
export const DAY_GROUP_KEY_PREFIX = 'day:';

/**
 * Local wall time (see `toLocalWallMs`) of a chapter's `dateFrom` (prd 3.6.1). Injected because
 * the plan has no time zones.
 */
export type ChapterStartWall = (chapter: Chapter) => number;

/**
 * Builds a {@link ChapterStartWall} from the trip items: the kept item of the chapter captured at
 * `dateFrom` (photos first, then videos) gives its own offset (`toLocalWallMs`); a chapter whose
 * start item is unknown uses `fallbackOffsetMin` at `dateFrom`.
 *
 * @param items capture times by item id (e.g. the trip's `MediaItem`s)
 * @param fallbackOffsetMin minutes east of UTC, or a resolver of the browser offset (prd 3.6.1)
 */
export function chapterStartWallResolver(
  items: ReadonlyMap<string, CaptureTime>,
  fallbackOffsetMin: number | OffsetResolver,
): ChapterStartWall {
  return (chapter) => {
    for (const id of [...chapter.itemIds, ...chapter.videoIds]) {
      const item = items.get(id);
      if (item !== undefined && item.capturedAt === chapter.dateFrom) {
        return toLocalWallMs(item, fallbackOffsetMin);
      }
    }
    return toLocalWallMs({ capturedAt: chapter.dateFrom, tzOffsetMin: null }, fallbackOffsetMin);
  };
}

/** One review day group (prd 3.22.6.3). */
export type ReviewGroup = {
  /** Stable key `day:<local day number>`. */
  readonly key: string;
  /** Trip day index n ≥ 1 (prd 3.6.4): calendar days since the trip's first local day + 1. */
  readonly dayIndex: number;
  /** The local calendar day as wall-time ms of its midnight (`Date.UTC(y, m, d)`). */
  readonly dateWallMs: number;
  /** `День {n} · {d MMMM}`. */
  readonly label: string;
  /** Distinct place names « · »-joined (≤ 2, then « и ещё {k}»), else `День {n}`. */
  readonly title: string;
  /** All chapters of the day, plan order. */
  readonly chapterIds: ReadonlyArray<string>;
  /** Keys of the chapters with a carousel, in effective publication order (prd 3.22.6.6). */
  readonly carouselKeys: ReadonlyArray<string>;
  /** Kept photos of all chapters of the day (videos are not counted, prd 3.22.6.10). */
  readonly photoCount: number;
};

/** Review layout: summary entry (if any) and day groups in plan order. */
export type ReviewLayout = {
  /** {@link SUMMARY_KEY} when `plan.summary` exists, else `null`. */
  readonly summaryKey: typeof SUMMARY_KEY | null;
  readonly groups: ReadonlyArray<ReviewGroup>;
};

/** One carousel in publication order (prd 3.22.6.6). */
export type PublicationEntry = {
  /** Carousel key: chapter id or {@link SUMMARY_KEY}. */
  readonly key: string;
  /** `null` for the summary. */
  readonly chapterId: string | null;
  /** Zero-padded number (`"00"` summary, `"01"`…), `null` when excluded from export. */
  readonly number: string | null;
  /** {@link ReviewGroup.key}, or {@link SUMMARY_KEY} for the summary. */
  readonly groupKey: string;
};

/** Group title (prd 3.22.6.3). */
function groupTitle(chapters: ReadonlyArray<Chapter>, dayIndex: number): string {
  const names = [...new Set(chapters.flatMap((c) => placeName(c) ?? []))];
  if (names.length === 0) return `День ${dayIndex}`;
  const shown = names.slice(0, GROUP_TITLE_MAX_PLACES).join(' · ');
  const rest = names.length - GROUP_TITLE_MAX_PLACES;
  return rest > 0 ? `${shown} и ещё ${rest}` : shown;
}

/**
 * Effective order of a group's carousel keys (prd 3.22.6.6): keys listed in `carouselOrder` first
 * in that relative order, the rest after them in plan order; keys outside the group, duplicates
 * and unknown keys are ignored.
 */
function effectiveOrder(
  planKeys: ReadonlyArray<string>,
  carouselOrder: ReadonlyArray<string>,
): string[] {
  const inGroup = new Set(planKeys);
  const listed = [...new Set(carouselOrder.filter((k) => inGroup.has(k)))];
  const listedSet = new Set(listed);
  return [...listed, ...planKeys.filter((k) => !listedSet.has(k))];
}

/**
 * Day groups of the review (prd 3.22.6.3): chapters grouped by the local calendar day of
 * `dateFrom` (wall time, prd 3.6.1); groups in plan order (first chapter of each day), chapters in
 * plan order. Day index n per prd 3.6.4, counted from the earliest chapter start day.
 * `carouselKeys` follow `overrides.carouselOrder` within the group (prd 3.22.6.6).
 *
 * @param startWall local wall time of each chapter's `dateFrom`
 */
export function reviewGroups(
  plan: TripPlan,
  overrides: PlanOverrides,
  startWall: ChapterStartWall,
): ReviewLayout {
  const walls = plan.chapters.map(startWall);
  const tripStart = walls.reduce((min, w) => Math.min(min, w), Number.POSITIVE_INFINITY);
  const byDay = new Map<number, Chapter[]>();
  plan.chapters.forEach((chapter, i) => {
    const day = localDayNumber(walls[i] ?? 0);
    const list = byDay.get(day);
    if (list === undefined) byDay.set(day, [chapter]);
    else list.push(chapter);
  });
  const groups = [...byDay].map(([day, chapters]): ReviewGroup => {
    const dateWallMs = day * MS_PER_DAY;
    const dayIndex = tripDayIndex(dateWallMs, tripStart);
    const planKeys = chapters.filter((c) => c.carousel !== null).map((c) => c.id);
    return {
      key: `${DAY_GROUP_KEY_PREFIX}${day}`,
      dayIndex,
      dateWallMs,
      label: `День ${dayIndex} · ${formatRuDateRange(dateWallMs, dateWallMs)}`,
      title: groupTitle(chapters, dayIndex),
      chapterIds: chapters.map((c) => c.id),
      carouselKeys: effectiveOrder(planKeys, overrides.carouselOrder ?? []),
      photoCount: chapters.reduce((sum, c) => sum + c.itemIds.length, 0),
    };
  });
  return { summaryKey: plan.summary === null ? null : SUMMARY_KEY, groups };
}

/** The group containing a carousel key, `null` for unknown keys and the summary. */
export function groupOfCarousel(layout: ReviewLayout, key: string): ReviewGroup | null {
  return layout.groups.find((g) => g.carouselKeys.includes(key)) ?? null;
}

function isExcluded(overrides: PlanOverrides, key: string): boolean {
  return overrides.carousels[key]?.excludedFromExport === true;
}

/**
 * Publication order and numbers (prd 3.22.6.6) — the single source of numbers for the UI and
 * the saved folders (prd 3.22.7.3). The summary (if any) comes first as `00`; then every shown
 * chapter carousel in effective order (groups in plan order, `carouselOrder` within a group),
 * numbered 1, 2… skipping `excludedFromExport` ones (their `number` is `null`; an excluded
 * summary is `null` too). Numbers are zero-padded to 2 digits, or to the width of the largest
 * number when it is > 99 — the same width for every number of the trip, the summary included
 * (`000` with 100+ carousels), so saved folders sort in publication order.
 *
 * @param startWall local wall time of each chapter's `dateFrom`
 */
export function publicationOrder(
  plan: TripPlan,
  overrides: PlanOverrides,
  startWall: ChapterStartWall,
): ReadonlyArray<PublicationEntry> {
  const { groups } = reviewGroups(plan, overrides, startWall);
  const shown = groups.flatMap((g) => {
    const trip = plan.trips?.find((t) => t.summary && g.chapterIds.includes(t.chapterIds[0]!));
    return [
      ...(trip ? [{ key: trip.key, groupKey: trip.key }] : []),
      ...g.carouselKeys.map((key) => ({ key, groupKey: g.key })),
    ];
  });
  const count = shown.filter((s) => !isExcluded(overrides, s.key)).length;
  const width = Math.max(PUBLICATION_NUMBER_MIN_WIDTH, String(count).length);
  const entries: PublicationEntry[] = [];
  if (plan.summary !== null) {
    entries.push({
      key: SUMMARY_KEY,
      chapterId: null,
      number: isExcluded(overrides, SUMMARY_KEY)
        ? null
        : String(SUMMARY_PUBLICATION_NUMBER).padStart(width, '0'),
      groupKey: SUMMARY_KEY,
    });
  }
  let n = 0;
  for (const { key, groupKey } of shown) {
    const excluded = isExcluded(overrides, key);
    if (!excluded) n += 1;
    const number = excluded ? null : String(n).padStart(width, '0');
    entries.push({
      key,
      chapterId: plan.trips?.some((t) => t.key === key) ? null : key,
      number,
      groupKey,
    });
  }
  return entries;
}

/** What a title is asked for: the summary, or a chapter with its group's day index. */
export type TitleTarget =
  | { readonly kind: 'summary' }
  | { readonly kind: 'chapter'; readonly chapter: Chapter; readonly dayIndex: number };

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Short title of a carousel (prd 3.22.6.7): the `title` override; else for an episode chapter
 * its part capitalised («Утро», «День, часть 1»); else the chapter's place name (city, else
 * country); else `День {n}`. The summary: «Итоги поездки».
 */
export function shortTitle(target: TitleTarget, override: CarouselOverride | undefined): string {
  if (override?.title !== undefined) return override.title;
  if (target.kind === 'summary') return SUMMARY_SHORT_TITLE;
  const { chapter, dayIndex } = target;
  if (chapter.part !== undefined) return capitalize(chapter.part);
  return placeName(chapter) ?? `День ${dayIndex}`;
}

/**
 * Full title of a carousel, used for saved folders (prd 3.22.6.7, prd 3.22.7.3): the `title`
 * override, else the chapter title; the summary: «Итоги поездки».
 */
export function fullTitle(target: TitleTarget, override: CarouselOverride | undefined): string {
  if (override?.title !== undefined) return override.title;
  return target.kind === 'summary' ? SUMMARY_SHORT_TITLE : target.chapter.title;
}
