/**
 * Builds a {@link CaptionContext} for one carousel of a plan (prd 3.22.8.2–8.5): kind, scene,
 * people condition, cover wall time, place and trip length. The plan has epoch ms only, so capture
 * times (with `tzOffsetMin`) and features come from the trip items; the browser offset is injected.
 */
import { placeName } from '../chapters/naming';
import { CAPTION_PEOPLE_MIN_SLIDES } from '../constants';
import {
  type CaptureTime,
  localDayNumber,
  type OffsetResolver,
  toLocalWallMs,
} from '../time/localWall';
import type { ItemFeatures } from '../types/features';
import { type Carousel, SUMMARY_KEY, type TripPlan } from '../types/plan';
import type { CaptionContext } from './generate';
import { carouselScene, type SceneModel } from './scene';
import { wallHour } from './slots';

/** The part of a trip item captions read; `MediaItem` satisfies it. */
export type CaptionItem = CaptureTime & {
  readonly features: Pick<ItemFeatures, 'embedding' | 'faces'> | null;
};

/** Input of {@link captionContext}. */
export type CaptionContextInput = {
  /** The effective plan (after `applyOverrides`), so slides and cover are the user's. */
  readonly plan: TripPlan;
  /** Carousel key: chapter id or `"summary"`. */
  readonly key: string;
  /** Trip items by id. */
  readonly items: ReadonlyMap<string, CaptionItem>;
  /** Minutes east of UTC, or a resolver of the browser offset (prd 3.6.1). */
  readonly fallbackOffsetMin: number | OffsetResolver;
  /** Scene prompt matrix; `null` (e.g. model unavailable) → scene `any`. */
  readonly sceneModel: SceneModel | null;
};

/** Summary place: the most frequent chapter country (ties → first in plan order), else `null`. */
function summaryPlace(plan: TripPlan): string | null {
  const counts = new Map<string, number>();
  for (const c of plan.chapters) {
    const country = c.place?.country ?? null;
    if (country !== null) counts.set(country, (counts.get(country) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [country, count] of counts) {
    if (count > bestCount) [best, bestCount] = [country, count];
  }
  return best;
}

/** Trip length in local calendar days, from every known chapter item (else chapter bounds). */
function tripDays(input: CaptionContextInput): number {
  const { plan, items, fallbackOffsetMin } = input;
  const walls = plan.chapters.flatMap((c) => {
    const known = [...c.itemIds, ...c.videoIds].flatMap((id) => items.get(id) ?? []);
    const times: ReadonlyArray<CaptureTime> =
      known.length > 0
        ? known
        : [c.dateFrom, c.dateTo].map((capturedAt) => ({ capturedAt, tzOffsetMin: null }));
    return times.map((t) => localDayNumber(toLocalWallMs(t, fallbackOffsetMin)));
  });
  if (walls.length === 0) return 1;
  return Math.max(...walls) - Math.min(...walls) + 1;
}

/** People condition (prd 3.22.8.2): faces ≥ 1 on ≥ 2 slides. */
function hasPeople(carousel: Carousel, items: ReadonlyMap<string, CaptionItem>): boolean {
  const withFaces = carousel.slides.filter(
    (s) => (items.get(s.itemId)?.features?.faces?.count ?? 0) >= 1,
  ).length;
  return withFaces >= CAPTION_PEOPLE_MIN_SLIDES;
}

/**
 * Carousel of a plan by key (prd 3.22.8): `"summary"` → the summary carousel, else the chapter's;
 * `null` when the key is unknown or has no carousel.
 */
export function planCarousel(plan: TripPlan, key: string): Carousel | null {
  if (key === SUMMARY_KEY) return plan.summary?.carousel ?? null;
  return (
    plan.trips?.find((t) => t.key === key)?.summary?.carousel ??
    plan.chapters.find((c) => c.id === key)?.carousel ??
    null
  );
}

/**
 * Caption context of a carousel (prd 3.22.8): `null` when the key is unknown or the chapter has no
 * carousel. Cover wall time = the cover item's own offset (`toLocalWallMs`); an unknown cover item
 * falls back to the chapter start (summary: the first chapter) with the browser offset.
 */
export function captionContext(input: CaptionContextInput): CaptionContext | null {
  const { plan, key, items } = input;
  const local = plan.trips?.find((t) => t.key === key);
  const isSummary = key === SUMMARY_KEY || !!local;
  const scoped = local
    ? { ...plan, chapters: plan.chapters.filter((c) => local.chapterIds.includes(c.id)) }
    : plan;
  const chapter = isSummary ? undefined : plan.chapters.find((c) => c.id === key);
  const carousel = planCarousel(plan, key);
  if (carousel === null) return null;
  const cover: CaptureTime = items.get(carousel.coverId) ?? {
    capturedAt: (chapter ?? plan.chapters[0])?.dateFrom ?? 0,
    tzOffsetMin: null,
  };
  const coverWallMs = toLocalWallMs(cover, input.fallbackOffsetMin);
  const embeddings = carousel.slides.map((s) => items.get(s.itemId)?.features?.embedding ?? null);
  return {
    key,
    seed: plan.seed,
    kind: isSummary ? 'summary' : 'chapter',
    scene: carouselScene(embeddings, wallHour(coverWallMs), input.sceneModel),
    people: hasPeople(carousel, items),
    coverWallMs,
    place:
      chapter === undefined
        ? plan.trips && !local
          ? null
          : summaryPlace(scoped)
        : placeName(chapter),
    tripDays: !isSummary
      ? 1
      : plan.trips && !local
        ? plan.trips.reduce(
            (days, t) =>
              days +
              tripDays({
                ...input,
                plan: {
                  ...plan,
                  chapters: plan.chapters.filter((c) => t.chapterIds.includes(c.id)),
                },
              }),
            0,
          )
        : tripDays({ ...input, plan: scoped }),
  };
}
