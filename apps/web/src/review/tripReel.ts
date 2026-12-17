import type { ExcludedItem, MediaItem } from '@trip-pack/core';
import { reelFrames, type ReelShot } from '@trip-pack/media-web';

import { selectedClip } from './carousel';
import { suggestMoment } from './moment';

type Candidate = { shot: ReelShot; time: number; manual: boolean };

/** Spread a limited number of shots across the entire trip. */
function spread<T>(items: T[], count: number): T[] {
  if (count >= items.length) return items;
  if (count <= 0) return [];
  if (count === 1) return items.slice(0, 1);
  return Array.from(
    { length: count },
    (_, i) => items[Math.round((i * (items.length - 1)) / (count - 1))] as T,
  );
}

export function fitTrip(candidates: Candidate[]) {
  const chosen = candidates.filter((c) => c.manual);
  let left = Math.max(0, 2700 - chosen.reduce((n, c) => n + reelFrames(shorten(c.shot)), 0));
  const photos = candidates.filter((c) => 'photo' in c.shot);
  const videos = candidates.filter((c) => !c.manual && 'file' in c.shot);
  const budget = Math.max(left - photos.length * 45, Math.floor(left * 0.6));
  let count = 0,
    cost = 0;
  for (const video of videos) {
    cost += reelFrames(shorten(video.shot));
    if (cost > budget && (count || cost > left)) break;
    count++;
  }
  for (const video of spread(videos, count)) {
    const frames = reelFrames(shorten(video.shot));
    if (frames > left) continue;
    chosen.push(video);
    left -= frames;
  }
  chosen.push(...spread(photos, Math.floor(left / 45)));
  return chosen.sort((a, b) => a.time - b.time).map((c) => c.shot);
}

function shorten(shot: ReelShot): ReelShot {
  if ('photo' in shot) return { ...shot, frames: 45 };
  const duration = Math.min(3, shot.end - shot.start);
  const start = shot.start + (shot.end - shot.start - duration) / 2;
  return { file: shot.file, start, end: start + duration };
}

/** Balance contiguous sections on a 120 BPM grid without repeating shots. */
export function splitReels(
  shots: readonly ReelShot[],
  bpm?: number,
  events?: Map<ReelShot, string>,
) {
  let cursor = 0;
  const timeline = shots.map((source) => {
    const shot = shorten(source);
    if (!bpm) return shot;
    const unit = 1800 / bpm;
    const max = 'photo' in shot ? 60 : reelFrames(shot);
    const desired = cursor + reelFrames(shot);
    const stop = Math.min(Math.round(desired / unit), Math.floor((cursor + max + 0.49) / unit));
    const frames = Math.round(stop * unit) - cursor;
    if (frames <= 0) {
      cursor += max;
      return shot;
    }
    cursor += frames;
    return 'photo' in shot
      ? { ...shot, frames }
      : { ...shot, end: Math.min(shot.end, shot.start + frames / 30) };
  });
  let remaining = timeline.reduce((sum, shot) => sum + reelFrames(shot), 0);
  let parts = Math.max(1, Math.round(remaining / 540));
  const reels: ReelShot[][] = [];
  let current: ReelShot[] = [];
  let frames = 0;
  for (const [index, shot] of timeline.entries()) {
    const n = reelFrames(shot);
    const source = shots[index],
      prior = shots[index - 1];
    const boundary = events && prior && source && events.get(prior) !== events.get(source);
    if (
      frames + n > 900 ||
      (boundary && frames >= 300 && remaining - frames >= 300) ||
      (parts > 1 && frames + n / 2 > remaining / parts && frames > 0)
    ) {
      reels.push(current);
      remaining -= frames;
      parts = Math.max(1, parts - 1);
      current = [];
      frames = 0;
    }
    current.push(shot);
    frames += n;
  }
  if (current.length) reels.push(current);
  return reels;
}

export async function tripShots(
  items: readonly (Pick<MediaItem, 'id' | 'kind' | 'capturedAt'> &
    Partial<Pick<MediaItem, 'features'>>)[],
  files: ReadonlyMap<string, File>,
  excluded: readonly Pick<ExcludedItem, 'itemId' | 'reason'>[],
  photo: (id: string) => Promise<ImageBitmap>,
  signal: AbortSignal,
  progress: (percent: number) => void,
  chapters: readonly { id: string; dateFrom: number; dateTo: number }[] = [],
) {
  const reasons = new Map(excluded.map((entry) => [entry.itemId, entry.reason]));
  const candidates: Candidate[] = [];
  let skipped = 0;
  const sorted = [...items].sort((a, b) => a.capturedAt - b.capturedAt);
  for (const [index, item] of sorted.entries()) {
    signal.throwIfAborted();
    const file = files.get(item.id);
    if (!file) continue;
    const time = item.capturedAt;
    const reason = reasons.get(item.id);
    if (item.kind === 'photo') {
      if (!reason)
        candidates.push({
          time,
          manual: false,
          shot: { photo: () => photo(item.id), faces: item.features?.faces ?? null },
        });
      continue;
    }
    const manual = selectedClip(file);
    if (!manual && reason && reason !== 'unsupported' && reason !== 'decode_failed') continue;
    try {
      const range =
        manual ??
        (await suggestMoment(file, signal, (p) =>
          progress(Math.floor(((index + p / 100) * 100) / sorted.length)),
        ));
      if (range)
        candidates.push({
          time,
          manual: !!manual,
          shot: { file, start: range.start, end: range.end },
        });
      else skipped++;
    } catch {
      signal.throwIfAborted();
      skipped++;
    }
  }
  signal.throwIfAborted();
  const events = new Map<ReelShot, string>();
  let index = 0;
  for (const candidate of candidates) {
    while (index + 1 < chapters.length) {
      const here = chapters[index],
        next = chapters[index + 1];
      if (!here || !next || candidate.time <= (here.dateTo + next.dateFrom) / 2) break;
      index++;
    }
    events.set(candidate.shot, chapters[index]?.id ?? '');
  }
  return { shots: fitTrip(candidates), skipped, events };
}
