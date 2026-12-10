/**
 * ZIP parts (prd 3.22.7.5, flow of prd 3.17.2): a large save-all archive is split so that a part
 * holds about `ZIP_PART_MAX_BYTES` of file data, **at carousel boundaries only** (never inside a
 * carousel). The split is planned before rendering from the estimated carousel sizes
 * (`slides × SLIDE_ESTIMATE_BYTES`, prd 3.22.7.2), so the part count and the part names are known
 * when part 1 starts and every later part renders only its own carousels. Pure: works on sizes only.
 */
import { ZIP_PART_MAX_BYTES, ZIP_PART_NAME_WORD } from './constants';
import { type CarouselJob, estimateSlidesBytes } from './exportCarousels';

/** Carousels `[start, end)` (indexes into the job list) of one part. */
export type PartRange = {
  readonly start: number;
  readonly end: number;
};

/**
 * Exclusive end index of the units (carousels) that go into the part starting at `start`. Greedy:
 * before a unit is added, a non-empty part with `bytes + size > maxPartBytes` is closed — `==`
 * still fits; an empty part always takes the next unit, even one larger than the limit (it gets a
 * part of its own).
 */
export function partEnd(
  sizesBytes: ReadonlyArray<number>,
  start: number,
  maxPartBytes: number = ZIP_PART_MAX_BYTES,
): number {
  let bytes = 0;
  let end = start;
  for (; end < sizesBytes.length; end++) {
    const size = sizesBytes[end] ?? 0;
    if (end > start && bytes + size > maxPartBytes) break;
    bytes += size;
  }
  return end;
}

/**
 * Ranges of every part over units of `sizesBytes` (prd 3.22.7.5). There is always at least one
 * part (possibly empty when there are no units); each further part holds at least one unit.
 */
export function splitZipParts(
  sizesBytes: ReadonlyArray<number>,
  maxPartBytes: number = ZIP_PART_MAX_BYTES,
): PartRange[] {
  const ranges: PartRange[] = [];
  let start = 0;
  do {
    const end = partEnd(sizesBytes, start, maxPartBytes);
    ranges.push({ start, end });
    start = end;
  } while (start < sizesBytes.length);
  return ranges;
}

/**
 * Parts of a save-all ZIP of `jobs` (prd 3.22.7.5): carousels split at their boundaries by their
 * estimated size `slides × 1.5 MiB`. Real slides may be larger or smaller than the estimate, so a
 * part's real size can differ from the limit; the split never depends on rendering.
 */
export function planZipParts(
  jobs: ReadonlyArray<CarouselJob>,
  maxPartBytes: number = ZIP_PART_MAX_BYTES,
): PartRange[] {
  return splitZipParts(
    jobs.map((job) => estimateSlidesBytes(job.slides.length)),
    maxPartBytes,
  );
}

/**
 * Download name of part `index` (1-based) of `partCount` (prd 3.17.2): one part → `<TripName>.zip`;
 * several → `<TripName> — часть {k}.zip` for every part, part 1 included. `rootName` is the
 * sanitized trip name.
 */
export function zipPartFileName(rootName: string, index: number, partCount: number): string {
  if (partCount <= 1) return `${rootName}.zip`;
  return `${rootName} — ${ZIP_PART_NAME_WORD} ${String(index)}.zip`;
}
