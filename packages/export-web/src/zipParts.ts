/**
 * ZIP parts (prd 3.17.2): the archive is split so that a part holds at most `ZIP_PART_MAX_BYTES` of
 * file data. Part 1 holds every carousel slide (never split), then originals chapter by chapter in
 * plan order; an original that would overflow a non-empty part starts the next one. Pure: works on
 * sizes only, so later parts can be built from the originals' `File.size` without re-rendering.
 */
import { SLIDE_BYTES_ESTIMATE, ZIP_PART_MAX_BYTES, ZIP_PART_NAME_WORD } from './constants';

/** What a part already holds before originals are assigned to it. */
export type PartFill = {
  readonly files: number;
  readonly bytes: number;
};

/** Originals `[start, end)` (indexes into the originals list) of one part. */
export type PartRange = {
  readonly start: number;
  readonly end: number;
};

const EMPTY_PART: PartFill = { files: 0, bytes: 0 };

/**
 * Exclusive end index of the originals that go into the part starting at original `start`, given
 * what the part already holds (`fill`, e.g. the slides of part 1). Greedy (prd 3.17.2): before an
 * original is added, a non-empty part with `bytes + size > maxPartBytes` is closed — `==` still
 * fits; an empty part always takes the next original, even one larger than the limit.
 */
export function partEnd(
  sizesBytes: ReadonlyArray<number>,
  start: number,
  fill: PartFill = EMPTY_PART,
  maxPartBytes: number = ZIP_PART_MAX_BYTES,
): number {
  let files = fill.files;
  let bytes = fill.bytes;
  let end = start;
  for (; end < sizesBytes.length; end++) {
    const size = sizesBytes[end] ?? 0;
    if (files > 0 && bytes + size > maxPartBytes) break;
    files += 1;
    bytes += size;
  }
  return end;
}

/**
 * Originals ranges of every part (prd 3.17.2). Part 1 always exists and starts with `part1` (the
 * slides already written); the following parts hold originals only, each at least one file.
 */
export function splitZipParts(
  sizesBytes: ReadonlyArray<number>,
  part1: PartFill,
  maxPartBytes: number = ZIP_PART_MAX_BYTES,
): PartRange[] {
  const ranges: PartRange[] = [{ start: 0, end: partEnd(sizesBytes, 0, part1, maxPartBytes) }];
  let start = ranges[0]?.end ?? 0;
  while (start < sizesBytes.length) {
    const end = partEnd(sizesBytes, start, EMPTY_PART, maxPartBytes);
    ranges.push({ start, end });
    start = end;
  }
  return ranges;
}

/**
 * Part count shown before saving (prd 3.17.2): `ceil((originalsBytes + slides · 3 MiB) / 1 GiB)`,
 * at least 1. An estimate: the real split is greedy per file and uses the rendered slide sizes.
 */
export function estimateZipParts(
  originalsBytes: number,
  slideCount: number,
  maxPartBytes: number = ZIP_PART_MAX_BYTES,
): number {
  const total = originalsBytes + slideCount * SLIDE_BYTES_ESTIMATE;
  return Math.max(1, Math.ceil(total / maxPartBytes));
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
