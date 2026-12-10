/**
 * Test helper (unit tests only, never imported by the app): a minimal `TripPlan` with the fields
 * the review read model uses (chapters with dates, place, carousel; the summary).
 */
import {
  type Carousel,
  type Chapter,
  chapterStartWallResolver,
  IDENTITY_COLOR,
  type Place,
  type TripPlan,
} from '@trip-pack/core';

/** Local wall = UTC (no item offsets). */
export const UTC_START = chapterStartWallResolver(new Map(), 0);

/** 2024-05-`day` `hh`:00 UTC. */
export function may(day: number, hh = 10): number {
  return Date.UTC(2024, 4, day, hh);
}

export function carouselOf(ids: ReadonlyArray<string>): Carousel {
  return {
    coverId: ids[0] ?? '',
    slides: ids.map((itemId) => ({
      itemId,
      mode: 'crop' as const,
      crop: { x: 0, y: 0, w: 1, h: 1 },
      color: IDENTITY_COLOR,
    })),
    coverOptions: [],
  };
}

type ChapterSpec = {
  readonly id: string;
  readonly dateFrom: number;
  readonly place?: Place | null;
  readonly part?: string;
  /** Slide ids; null = no carousel. Default: `<id>-1…3`. */
  readonly slides?: ReadonlyArray<string> | null;
};

export function chapterOf(spec: ChapterSpec): Chapter {
  const slides = spec.slides === undefined ? [1, 2, 3].map((n) => `${spec.id}-${String(n)}`) : spec.slides;
  const photos = slides ?? [`${spec.id}-p`];
  return {
    id: spec.id,
    title: spec.place?.name ?? spec.id,
    place: spec.place ?? null,
    dateFrom: spec.dateFrom,
    dateTo: spec.dateFrom + 3_600_000,
    itemIds: [...photos],
    videoIds: [],
    carousel: slides === null ? null : carouselOf(slides),
    alternates: [],
    ...(spec.part === undefined ? {} : { part: spec.part }),
  };
}

/** A plan of `chapters`; `summary` = slide ids of the trip summary (null = none). */
export function planOf(
  chapters: ReadonlyArray<ChapterSpec>,
  summary: ReadonlyArray<string> | null = null,
): TripPlan {
  return {
    chapters: chapters.map(chapterOf),
    summary:
      summary === null ? null : { title: 'Итоги поездки', carousel: carouselOf(summary), alternates: [] },
    format: '4:5',
    look: 'natural',
    excluded: [],
    suspects: [],
  } as unknown as TripPlan;
}
