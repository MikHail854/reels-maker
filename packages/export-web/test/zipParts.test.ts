import { describe, expect, it } from 'vitest';

import { SLIDE_ESTIMATE_BYTES, ZIP_PART_MAX_BYTES } from '../src/constants';
import { partEnd, planZipParts, splitZipParts, zipPartFileName } from '../src/zipParts';
import { jobsOf, makePlan } from './helpers';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

describe('ZIP part constants', () => {
  it('is 1 GiB of file data per part and 1.5 MiB per estimated slide', () => {
    // prd 3.22.7.5 (1 GiB), prd 3.22.7.2 (s × 1.5 MiB)
    expect([ZIP_PART_MAX_BYTES, SLIDE_ESTIMATE_BYTES]).toEqual([GIB, 1.5 * MIB]);
  });
});

describe('partEnd', () => {
  it('takes every carousel when they fit into the part', () => {
    // prd 3.22.7.5: greedy
    const end = partEnd([10, 20, 30], 0, 100);

    expect(end).toBe(3);
  });

  it('keeps a carousel in the part when the part reaches the limit exactly', () => {
    // prd 3.22.7.5: closed only when partBytes + size > limit
    const end = partEnd([40, 60, 1], 0, 100);

    expect(end).toBe(2);
  });

  it('closes the part before a carousel that would exceed the limit', () => {
    // prd 3.22.7.5: never split inside a carousel — the next part starts with it
    const end = partEnd([60, 41, 10], 0, 100);

    expect(end).toBe(1);
  });

  it('puts a carousel larger than the limit into an empty part alone', () => {
    // prd 3.22.7.5: a single carousel larger than the limit gets its own part
    const end = partEnd([250, 10], 0, 100);

    expect(end).toBe(1);
  });

  it('starts at the given carousel when building a later part', () => {
    const end = partEnd([90, 50, 50, 50], 1, 100);

    expect(end).toBe(3);
  });
});

describe('splitZipParts', () => {
  it('returns one empty part when there is nothing to save', () => {
    const ranges = splitZipParts([], 100);

    expect(ranges).toEqual([{ start: 0, end: 0 }]);
  });

  it('splits the carousels greedily into consecutive parts', () => {
    // prd 3.22.7.5: at carousel boundaries, in publication order
    const ranges = splitZipParts([30, 40, 30, 200, 50, 50], 100);

    expect(ranges).toEqual([
      { start: 0, end: 3 },
      { start: 3, end: 4 },
      { start: 4, end: 6 },
    ]);
  });
});

describe('planZipParts', () => {
  const PLAN = makePlan([
    { id: 'c1', title: 'A', photos: ['a1', 'a2'], slides: ['a1', 'a2'] },
    { id: 'c2', title: 'B', photos: ['b1', 'b2', 'b3'], slides: ['b1', 'b2', 'b3'] },
    { id: 'c3', title: 'C', photos: ['c1'], slides: ['c1'] },
  ]);

  it('keeps every carousel in one part when the estimate fits into 1 GiB', () => {
    // prd 3.22.7.5: ≈ 1.5 MiB × slides ≤ 1 GiB → one part
    expect(planZipParts(jobsOf(PLAN))).toEqual([{ start: 0, end: 3 }]);
  });

  it('splits at carousel boundaries by the estimated carousel size', () => {
    // prd 3.22.7.5: 2 + 3 slides = 7.5 MiB > 6 MiB → c2 starts part 2; c2 + c3 = 6 MiB fits
    const ranges = planZipParts(jobsOf(PLAN), 4 * SLIDE_ESTIMATE_BYTES);

    expect(ranges).toEqual([
      { start: 0, end: 1 },
      { start: 1, end: 3 },
    ]);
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
