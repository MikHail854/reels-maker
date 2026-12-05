/**
 * Chapter segmentation (prd 3.6.1–3.6.3, 3.6.5): splits the kept items of a trip into chapters at
 * time / day / distance boundaries and merges too-small chapters into a same-day neighbour.
 * Pure and deterministic: no clock, no time zone access (the browser offset is injected).
 */
import {
  CHAPTER_CAROUSEL_MIN_PHOTOS,
  CHAPTER_DAY_CHANGE_GAP_MS,
  CHAPTER_MAX_GAP_MS,
  CHAPTER_MAX_JUMP_KM,
  CHAPTER_MERGE_MIN_PHOTOS,
} from '../constants';
import { compareCaptureOrder } from '../ingest/limit';
import { localDayNumber, type OffsetResolver, toLocalWallMs } from '../time/localWall';
import { AppError } from '../types/errors';
import type { MediaItem } from '../types/media';
import { haversineKm } from './geo';

/** The fields of a kept item that chapters use (a `MediaItem` fits). */
export type ChapterItem = Pick<
  MediaItem,
  'id' | 'kind' | 'relativePath' | 'capturedAt' | 'tzOffsetMin' | 'gps'
>;

/** A kept item with its local wall-clock capture time (see `toLocalWallMs`). */
export type ChapterEntry<T extends ChapterItem = ChapterItem> = {
  readonly item: T;
  /** Local wall-clock capture time written as UTC ms. */
  readonly wallMs: number;
};

/** One chapter before naming: its entries in capture order (never empty). */
export type ChapterSegment<T extends ChapterItem = ChapterItem> = {
  readonly entries: ReadonlyArray<ChapterEntry<T>>;
};

/** Options of {@link segmentChapters}. */
export type SegmentOptions = {
  /**
   * Offset used for the local wall time of items without `tzOffsetMin`: minutes east of UTC, or
   * a resolver of the browser offset at the capture instant (prd 3.6.1).
   */
  readonly fallbackOffsetMin: number | OffsetResolver;
};

/**
 * True when a chapter boundary lies between consecutive items `a` → `b` (prd 3.6.2):
 * gap ≥ 4 h; or the local calendar day changes and gap ≥ 1 h; or both are geotagged and
 * ≥ 30 km apart (haversine). The gap is the real elapsed time (`capturedAt`, UTC), so a time
 * zone change during a flight does not fake a gap.
 */
export function isChapterBoundary(a: ChapterEntry, b: ChapterEntry): boolean {
  const gapMs = b.item.capturedAt - a.item.capturedAt;
  if (gapMs >= CHAPTER_MAX_GAP_MS) return true;
  const dayChanged = localDayNumber(a.wallMs) !== localDayNumber(b.wallMs);
  if (dayChanged && gapMs >= CHAPTER_DAY_CHANGE_GAP_MS) return true;
  const ga = a.item.gps;
  const gb = b.item.gps;
  return (
    ga !== null && gb !== null && haversineKm(ga.lat, ga.lon, gb.lat, gb.lon) >= CHAPTER_MAX_JUMP_KM
  );
}

/** Number of kept photos (not videos) of a segment. */
export function segmentPhotoCount(segment: ChapterSegment): number {
  return segment.entries.reduce((n, e) => n + (e.item.kind === 'photo' ? 1 : 0), 0);
}

/** prd 3.6.5: a chapter gets a carousel only with ≥ 3 kept photos. */
export function chapterHasCarousel(photoCount: number): boolean {
  return photoCount >= CHAPTER_CAROUSEL_MIN_PHOTOS;
}

function at<T>(list: ReadonlyArray<T>, index: number): T {
  const value = list[index];
  if (value === undefined) throw new AppError('E_INTERNAL', 'empty chapter segment');
  return value;
}

function first<T>(list: ReadonlyArray<T>): T {
  return at(list, 0);
}

function last<T>(list: ReadonlyArray<T>): T {
  return at(list, list.length - 1);
}

/** Splits capture-ordered entries at every boundary (prd 3.6.2). */
function splitAtBoundaries<T extends ChapterItem>(
  entries: ReadonlyArray<ChapterEntry<T>>,
): ChapterEntry<T>[][] {
  const chapters: ChapterEntry<T>[][] = [];
  let current: ChapterEntry<T>[] = [];
  for (const entry of entries) {
    const prev = current[current.length - 1];
    if (prev !== undefined && isChapterBoundary(prev, entry)) {
      chapters.push(current);
      current = [];
    }
    current.push(entry);
  }
  if (current.length > 0) chapters.push(current);
  return chapters;
}

/** Gap (ms) between two adjacent chapters when they meet on the same local day, else null. */
function sameDayGapMs(earlier: ReadonlyArray<ChapterEntry>, later: ReadonlyArray<ChapterEntry>) {
  const a = last(earlier);
  const b = first(later);
  if (localDayNumber(a.wallMs) !== localDayNumber(b.wallMs)) return null;
  return b.item.capturedAt - a.item.capturedAt;
}

/**
 * Index of the neighbour chapter `i` merges into (prd 3.6.3), or null. Eligible neighbours meet
 * chapter `i` on the same local day (the last item of the earlier and the first item of the
 * later chapter share a local calendar day); the time-closer one wins (gap between those two
 * items); a tie goes to the previous neighbour.
 */
function mergeTarget(chapters: ReadonlyArray<ReadonlyArray<ChapterEntry>>, i: number) {
  const self = chapters[i];
  if (self === undefined) return null;
  const prev = chapters[i - 1];
  const next = chapters[i + 1];
  const prevGap = prev === undefined ? null : sameDayGapMs(prev, self);
  const nextGap = next === undefined ? null : sameDayGapMs(self, next);
  if (prevGap === null) return nextGap === null ? null : i + 1;
  if (nextGap === null) return i - 1;
  return nextGap < prevGap ? i + 1 : i - 1;
}

function photoCount(entries: ReadonlyArray<ChapterEntry>): number {
  return segmentPhotoCount({ entries });
}

/**
 * Merges chapters with < 6 kept photos into their time-closer same-day neighbour (prd 3.6.3),
 * repeatedly: each step merges the chronologically first small chapter that has an eligible
 * neighbour, until none is left (a merged chapter that is still small may merge again). Chapters
 * without an eligible neighbour stay as they are.
 *
 * After merging `lo` and `lo + 1`, chapters before `lo - 1` keep their neighbours and stay
 * ineligible, so the scan resumes at `lo - 1` (same result as rescanning from 0).
 */
function mergeSmallChapters<T extends ChapterItem>(
  initial: ReadonlyArray<ChapterEntry<T>[]>,
): ChapterEntry<T>[][] {
  const chapters = [...initial];
  const counts = chapters.map(photoCount);
  let i = 0;
  while (i < chapters.length) {
    const target = (counts[i] ?? 0) < CHAPTER_MERGE_MIN_PHOTOS ? mergeTarget(chapters, i) : null;
    if (target === null) {
      i += 1;
      continue;
    }
    const lo = Math.min(i, target);
    chapters.splice(lo, 2, [...(chapters[lo] ?? []), ...(chapters[lo + 1] ?? [])]);
    counts.splice(lo, 2, (counts[lo] ?? 0) + (counts[lo + 1] ?? 0));
    i = Math.max(0, lo - 1);
  }
  return chapters;
}

/**
 * Splits the kept photos and videos of a trip into chapters (prd 3.6.1–3.6.3).
 * Items are sorted by capture order (`capturedAt`, then path, then id); day boundaries use the
 * local wall time of capture (item `tzOffsetMin`, else `options.fallbackOffsetMin`).
 * Deterministic; the input is not modified. Empty input → no chapters.
 *
 * @param items kept items only (excluded items must be filtered out by the caller)
 * @returns chapters in chronological order, each with its entries in capture order
 */
export function segmentChapters<T extends ChapterItem>(
  items: ReadonlyArray<T>,
  options: SegmentOptions,
): ChapterSegment<T>[] {
  const entries = [...items]
    .sort(compareCaptureOrder)
    .map((item) => ({ item, wallMs: toLocalWallMs(item, options.fallbackOffsetMin) }));
  return mergeSmallChapters(splitAtBoundaries(entries)).map((chapter) => ({ entries: chapter }));
}

/**
 * First entry of a segment.
 *
 * @throws AppError `E_INTERNAL` when the segment is empty (segments from
 *   {@link segmentChapters} never are)
 */
export function segmentFirst<T extends ChapterItem>(segment: ChapterSegment<T>): ChapterEntry<T> {
  return first(segment.entries);
}

/**
 * Last entry of a segment.
 *
 * @throws AppError `E_INTERNAL` when the segment is empty
 */
export function segmentLast<T extends ChapterItem>(segment: ChapterSegment<T>): ChapterEntry<T> {
  return last(segment.entries);
}
