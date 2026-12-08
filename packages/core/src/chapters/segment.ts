/**
 * Chapter segmentation (prd 3.6.1–3.6.3, 3.6.5, 3.18.1): splits the kept items of a trip into
 * chapters at time / day / distance boundaries, merges too-small chapters into a same-day
 * neighbour and splits dense chapters into episodes (long episodes are cut adaptively,
 * prd 3.18.1.2a).
 * Pure and deterministic: no clock, no time zone access (the browser offset is injected).
 */
import {
  CHAPTER_CAROUSEL_MIN_PHOTOS,
  CHAPTER_DAY_CHANGE_GAP_MS,
  CHAPTER_MAX_GAP_MS,
  CHAPTER_MAX_JUMP_KM,
  CHAPTER_MERGE_MIN_PHOTOS,
  EPISODE_ADAPTIVE_MAX_PHOTOS,
  EPISODE_ADAPTIVE_MIN_GAP_MS,
  EPISODE_JUMP_MIN_GAP_MS,
  EPISODE_MAX_GAP_MS,
  EPISODE_MAX_JUMP_KM,
  EPISODE_MIN_PHOTOS,
  EPISODE_SPLIT_MIN_PHOTOS,
} from '../constants';
import { compareCaptureOrder } from '../ingest/limit';
import { localDayNumber, type OffsetResolver, toLocalWallMs } from '../time/localWall';
import { AppError } from '../types/errors';
import type { GeoPoint, MediaItem } from '../types/media';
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

/** Position of an episode inside its split chapter (prd 3.18.1). */
export type EpisodeInfo = {
  /** Index of the parent chapter among the chapters after the merge of prd 3.6.3. */
  readonly group: number;
  /** Index of the episode among the episodes of its parent chapter (0-based, time order). */
  readonly index: number;
  /** Number of episodes of the parent chapter (≥ 2). */
  readonly count: number;
};

/** One chapter before naming: its entries in capture order (never empty). */
export type ChapterSegment<T extends ChapterItem = ChapterItem> = {
  readonly entries: ReadonlyArray<ChapterEntry<T>>;
  /** Episode of a split dense chapter (prd 3.18.1); `null` for a chapter that was not split. */
  readonly episode: EpisodeInfo | null;
};

/** The entries of a segment (a {@link ChapterSegment} fits). */
type SegmentEntries<T extends ChapterItem = ChapterItem> = Pick<ChapterSegment<T>, 'entries'>;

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

/**
 * True when an episode boundary lies between consecutive items `a` → `b` of a dense chapter
 * (prd 3.18.1.1): gap (`capturedAt`) ≥ 30 min; or `b` is geotagged, `lastGps` (the position of
 * the last geotagged item before `b` in the chapter, possibly `a` itself) exists, it is
 * ≥ 1.5 km from `b` (haversine) and the gap `a` → `b` is ≥ 10 min — so frames shot from a moving
 * car or train every few minutes do not split.
 *
 * @param lastGps GPS of the last geotagged item before `b` in the chapter, null when none
 */
export function isEpisodeBoundary(
  a: ChapterEntry,
  b: ChapterEntry,
  lastGps: GeoPoint | null,
): boolean {
  const gapMs = b.item.capturedAt - a.item.capturedAt;
  if (gapMs >= EPISODE_MAX_GAP_MS) return true;
  const gb = b.item.gps;
  if (gb === null || lastGps === null || gapMs < EPISODE_JUMP_MIN_GAP_MS) return false;
  return haversineKm(lastGps.lat, lastGps.lon, gb.lat, gb.lon) >= EPISODE_MAX_JUMP_KM;
}

/** Number of kept photos (not videos) of a segment. */
export function segmentPhotoCount(segment: SegmentEntries): number {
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

/** Gap (ms) between two adjacent episodes of one chapter; every neighbour is eligible. */
function plainGapMs(earlier: ReadonlyArray<ChapterEntry>, later: ReadonlyArray<ChapterEntry>) {
  return first(later).item.capturedAt - last(earlier).item.capturedAt;
}

/** Gap between adjacent groups, or null when the later one may not merge with the earlier one. */
type NeighbourGap = (
  earlier: ReadonlyArray<ChapterEntry>,
  later: ReadonlyArray<ChapterEntry>,
) => number | null;

/**
 * Index of the neighbour group `i` merges into (prd 3.6.3, 3.18.1.2), or null. Eligible
 * neighbours are those with a non-null `gapOf` (chapters: same local day; episodes: always); the
 * time-closer one wins (gap between the last item of the earlier and the first item of the later
 * group); a tie goes to the previous neighbour.
 */
function mergeTarget(
  groups: ReadonlyArray<ReadonlyArray<ChapterEntry>>,
  i: number,
  gapOf: NeighbourGap,
) {
  const self = groups[i];
  if (self === undefined) return null;
  const prev = groups[i - 1];
  const next = groups[i + 1];
  const prevGap = prev === undefined ? null : gapOf(prev, self);
  const nextGap = next === undefined ? null : gapOf(self, next);
  if (prevGap === null) return nextGap === null ? null : i + 1;
  if (nextGap === null) return i - 1;
  return nextGap < prevGap ? i + 1 : i - 1;
}

function photoCount(entries: ReadonlyArray<ChapterEntry>): number {
  return segmentPhotoCount({ entries });
}

/**
 * Merges groups with < `minPhotos` kept photos into their time-closer eligible neighbour,
 * repeatedly: each step merges the chronologically first small group that has an eligible
 * neighbour, until none is left (a merged group that is still small may merge again). Groups
 * without an eligible neighbour stay as they are. Chapters: prd 3.6.3 (< 6, same local day);
 * episodes: prd 3.18.1.2 (< 12, any neighbour of the same chapter).
 *
 * After merging `lo` and `lo + 1`, groups before `lo - 1` keep their neighbours and stay
 * ineligible, so the scan resumes at `lo - 1` (same result as rescanning from 0).
 */
function mergeSmall<T extends ChapterItem>(
  initial: ReadonlyArray<ChapterEntry<T>[]>,
  minPhotos: number,
  gapOf: NeighbourGap,
): ChapterEntry<T>[][] {
  const chapters = [...initial];
  const counts = chapters.map(photoCount);
  let i = 0;
  while (i < chapters.length) {
    const target = (counts[i] ?? 0) < minPhotos ? mergeTarget(chapters, i, gapOf) : null;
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

/** Splits the capture-ordered entries of one chapter at every episode boundary (prd 3.18.1.1). */
function splitAtEpisodeBoundaries<T extends ChapterItem>(
  entries: ReadonlyArray<ChapterEntry<T>>,
): ChapterEntry<T>[][] {
  const episodes: ChapterEntry<T>[][] = [];
  let current: ChapterEntry<T>[] = [];
  let lastGps: GeoPoint | null = null;
  for (const entry of entries) {
    const prev = current[current.length - 1];
    if (prev !== undefined && isEpisodeBoundary(prev, entry, lastGps)) {
      episodes.push(current);
      current = [];
    }
    current.push(entry);
    if (entry.item.gps !== null) lastGps = entry.item.gps;
  }
  if (current.length > 0) episodes.push(current);
  return episodes;
}

/**
 * Index `j` of the adaptive cut of an episode (prd 3.18.1.2a): the cut lies between items
 * `j - 1` and `j`. Picks the largest gap (`capturedAt`, between consecutive items, videos
 * included) that is ≥ 10 min and leaves ≥ 12 kept photos on both sides; tie → the earliest gap.
 * Null when no gap qualifies.
 */
function adaptiveCutIndex(entries: ReadonlyArray<ChapterEntry>): number | null {
  const total = photoCount(entries);
  let best: number | null = null;
  let bestGapMs = -1;
  let photosBefore = 0;
  for (let j = 1; j < entries.length; j += 1) {
    const prev = at(entries, j - 1);
    if (prev.item.kind === 'photo') photosBefore += 1;
    const gapMs = at(entries, j).item.capturedAt - prev.item.capturedAt;
    const sidesOk =
      photosBefore >= EPISODE_MIN_PHOTOS && total - photosBefore >= EPISODE_MIN_PHOTOS;
    if (sidesOk && gapMs >= EPISODE_ADAPTIVE_MIN_GAP_MS && gapMs > bestGapMs) {
      best = j;
      bestGapMs = gapMs;
    }
  }
  return best;
}

/**
 * Adaptive split of a long episode (prd 3.18.1.2a): while it has > 60 kept photos it is cut at
 * {@link adaptiveCutIndex} and both parts are checked again; without a valid gap it stays whole.
 */
function splitLongEpisode<T extends ChapterItem>(entries: ChapterEntry<T>[]): ChapterEntry<T>[][] {
  if (photoCount(entries) <= EPISODE_ADAPTIVE_MAX_PHOTOS) return [entries];
  const cut = adaptiveCutIndex(entries);
  if (cut === null) return [entries];
  return [...splitLongEpisode(entries.slice(0, cut)), ...splitLongEpisode(entries.slice(cut))];
}

/**
 * Splits every chapter with > 40 kept photos into episodes (prd 3.18.1): boundaries per
 * {@link isEpisodeBoundary}, then episodes with < 12 kept photos merge into the time-closer
 * neighbour episode (tie → previous), then episodes with > 60 kept photos are cut at their
 * largest eligible gap (prd 3.18.1.2a). A chapter left with one episode stays unsplit
 * (`episode = null`); otherwise each episode becomes a segment tagged with its position.
 *
 * @param chapters chapters after the merge of prd 3.6.3, chronological
 */
function splitDenseChapters<T extends ChapterItem>(
  chapters: ReadonlyArray<ChapterEntry<T>[]>,
): ChapterSegment<T>[] {
  return chapters.flatMap((chapter, group): ChapterSegment<T>[] => {
    if (photoCount(chapter) <= EPISODE_SPLIT_MIN_PHOTOS)
      return [{ entries: chapter, episode: null }];
    const episodes = mergeSmall(
      splitAtEpisodeBoundaries(chapter),
      EPISODE_MIN_PHOTOS,
      plainGapMs,
    ).flatMap(splitLongEpisode);
    if (episodes.length <= 1) return [{ entries: chapter, episode: null }];
    return episodes.map((entries, index) => ({
      entries,
      episode: { group, index, count: episodes.length },
    }));
  });
}

/**
 * Splits the kept photos and videos of a trip into chapters (prd 3.6.1–3.6.3, 3.18.1).
 * Items are sorted by capture order (`capturedAt`, then path, then id); day boundaries use the
 * local wall time of capture (item `tzOffsetMin`, else `options.fallbackOffsetMin`). After the
 * merge of small chapters, chapters with > 40 kept photos are split into episodes (prd 3.18.1),
 * including the adaptive cut of episodes with > 60 kept photos (prd 3.18.1.2a); the first
 * episode starts with the chapter's first item, so it keeps the chapter id.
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
  const chapters = mergeSmall(splitAtBoundaries(entries), CHAPTER_MERGE_MIN_PHOTOS, sameDayGapMs);
  return splitDenseChapters(chapters);
}

/**
 * First entry of a segment.
 *
 * @throws AppError `E_INTERNAL` when the segment is empty (segments from
 *   {@link segmentChapters} never are)
 */
export function segmentFirst<T extends ChapterItem>(segment: SegmentEntries<T>): ChapterEntry<T> {
  return first(segment.entries);
}

/**
 * Last entry of a segment.
 *
 * @throws AppError `E_INTERNAL` when the segment is empty
 */
export function segmentLast<T extends ChapterItem>(segment: SegmentEntries<T>): ChapterEntry<T> {
  return last(segment.entries);
}
