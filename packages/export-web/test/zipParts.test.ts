import { describe, expect, it } from 'vitest';

import { SLIDE_BYTES_ESTIMATE, ZIP_PART_MAX_BYTES } from '../src/constants';
import { estimateZipParts, partEnd, splitZipParts, zipPartFileName } from '../src/zipParts';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

describe('ZIP_PART_MAX_BYTES', () => {
  it('is 1 GiB of file data per part', () => {
    // prd 3.17.2
    expect([ZIP_PART_MAX_BYTES, SLIDE_BYTES_ESTIMATE]).toEqual([GIB, 3 * MIB]);
  });
});

describe('partEnd', () => {
  it('takes every original when they fit into the part', () => {
    // prd 3.17.2: greedy
    const end = partEnd([10, 20, 30], 0, { files: 0, bytes: 0 }, 100);

    expect(end).toBe(3);
  });

  it('keeps an original in the part when the part reaches the limit exactly', () => {
    // prd 3.17.2: closed only when partBytes + size > limit
    const end = partEnd([40, 60, 1], 0, { files: 0, bytes: 0 }, 100);

    expect(end).toBe(2);
  });

  it('closes the part before an original that would exceed the limit', () => {
    // prd 3.17.2: the next part starts with that file
    const end = partEnd([60, 41, 10], 0, { files: 0, bytes: 0 }, 100);

    expect(end).toBe(1);
  });

  it('puts an original larger than the limit into an empty part alone', () => {
    // prd 3.17.2: a single file larger than the limit gets a part of its own
    const end = partEnd([250, 10], 0, { files: 0, bytes: 0 }, 100);

    expect(end).toBe(1);
  });

  it('starts at the given original when building a later part', () => {
    const end = partEnd([90, 50, 50, 50], 1, { files: 0, bytes: 0 }, 100);

    expect(end).toBe(3);
  });

  it('closes part 1 before the first original when the slides leave no room', () => {
    // prd 3.17.2: slides make part 1 non-empty; carousels are never split from part 1
    const end = partEnd([30], 0, { files: 5, bytes: 80 }, 100);

    expect(end).toBe(0);
  });
});

describe('splitZipParts', () => {
  it('returns one empty part 1 when there are no originals', () => {
    // prd 3.17.2: carousels only → one part
    const ranges = splitZipParts([], { files: 3, bytes: 9 * MIB });

    expect(ranges).toEqual([{ start: 0, end: 0 }]);
  });

  it('splits the originals greedily into consecutive parts after the slides', () => {
    // prd 3.17.2: slides, then originals in plan order
    const ranges = splitZipParts([30, 40, 30, 200, 50, 50], { files: 2, bytes: 20 }, 100);

    expect(ranges).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 3 },
      { start: 3, end: 4 },
      { start: 4, end: 6 },
    ]);
  });

  it('keeps part 1 for the slides only when the first original does not fit', () => {
    // prd 3.17.2: heavy slides close part 1 before the first original
    const ranges = splitZipParts([50, 50], { files: 1, bytes: 90 }, 100);

    expect(ranges).toEqual([
      { start: 0, end: 0 },
      { start: 0, end: 2 },
    ]);
  });

  it('fills an empty part 1 with originals when there are no slides', () => {
    const ranges = splitZipParts([150, 10], { files: 0, bytes: 0 }, 100);

    expect(ranges).toEqual([
      { start: 0, end: 1 },
      { start: 1, end: 2 },
    ]);
  });
});

describe('estimateZipParts', () => {
  it('estimates ceil((originals + slides · 3 MiB) / 1 GiB) parts', () => {
    // prd 3.17.2
    expect(estimateZipParts(2 * GIB, 100)).toBe(3);
  });

  it('estimates one part when everything fits into 1 GiB exactly', () => {
    // prd 3.17.2
    expect(estimateZipParts(GIB - 10 * 3 * MIB, 10)).toBe(1);
  });

  it('estimates at least one part when nothing is saved', () => {
    expect(estimateZipParts(0, 0)).toBe(1);
  });
});

describe('zipPartFileName', () => {
  it('names a single part <TripName>.zip', () => {
    // prd 3.17.2
    expect(zipPartFileName('Trip_2024', 1, 1)).toBe('Trip_2024.zip');
  });

  it('names every part of a split archive <TripName> — часть {k}.zip', () => {
    // prd 3.17.2: part 1 included
    const names = [1, 2, 3].map((k) => zipPartFileName('Италия', k, 3));

    expect(names).toEqual(['Италия — часть 1.zip', 'Италия — часть 2.zip', 'Италия — часть 3.zip']);
  });
});
