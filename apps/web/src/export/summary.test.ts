import { IDENTITY_COLOR, type Slide } from '@trip-pack/core';
import { type CarouselJob, SLIDE_ESTIMATE_BYTES } from '@trip-pack/export-web';
import { describe, expect, it } from 'vitest';

import { exportSummary, sizeParts } from './summary';

function slide(itemId: string): Slide {
  return {
    itemId,
    mode: 'crop',
    crop: { x: 0, y: 0, w: 1, h: 1 },
    color: IDENTITY_COLOR,
  };
}

function job(key: string, number: string, slides: number): CarouselJob {
  return {
    key,
    number,
    title: key,
    folder: `${number} ${key}`,
    slides: Array.from({ length: slides }, (_, i) => slide(`${key}${String(i)}`)),
    format: '4:5',
  };
}

/** Summary (2 slides) + two chapters (3 + 2 slides). */
const JOBS = [job('summary', '00', 2), job('a', '01', 3), job('b', '02', 2)];

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

describe('exportSummary', () => {
  it('counts the carousels, their slides and the 1.5 MiB-per-slide estimate (prd 3.22.7.2)', () => {
    const summary = exportSummary(JOBS, 1, { target: 'zip' });

    expect(summary).toEqual({
      carousels: 3,
      slides: 7,
      skippedCarousels: 1,
      estimatedBytes: 7 * SLIDE_ESTIMATE_BYTES,
      zipParts: 1,
      files: 7,
    });
  });

  it('splits a large ZIP into parts at carousel boundaries (prd 3.22.7.5)', () => {
    // 3 carousels × 300 slides × 1.5 MiB = 450 MiB each → 2 fit into 1 GiB, the third does not
    const big = [job('a', '01', 300), job('b', '02', 300), job('c', '03', 300)];

    const summary = exportSummary(big, 0, { target: 'zip' });

    expect(summary.zipParts).toBe(2);
  });

  it('reports one part when the target is a folder', () => {
    const big = [job('a', '01', 800), job('b', '02', 800)];

    const summary = exportSummary(big, 0, { target: 'directory' });

    expect(summary.zipParts).toBe(1);
  });
});

describe('sizeParts', () => {
  it('shows whole megabytes below 1 GiB', () => {
    expect(sizeParts(350 * MIB + 1000)).toEqual({ value: '350', unit: 'mb' });
  });

  it('shows at least 1 MB for a small non-empty size', () => {
    expect([sizeParts(10), sizeParts(0)]).toEqual([
      { value: '1', unit: 'mb' },
      { value: '0', unit: 'mb' },
    ]);
  });

  it('shows gigabytes with one decimal and a comma from 1 GiB', () => {
    expect(sizeParts(1.44 * GIB)).toEqual({ value: '1,4', unit: 'gb' });
  });
});
