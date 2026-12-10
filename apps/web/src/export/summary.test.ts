import { IDENTITY_COLOR, type Slide } from '@trip-pack/core';
import { type CarouselJob, SLIDE_ESTIMATE_BYTES } from '@trip-pack/export-web';
import { describe, expect, it } from 'vitest';

import { estimateMegabytes, exportSummary } from './summary';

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

describe('estimateMegabytes', () => {
  // prd 3.22.7.2: «≈ {MB} МБ», rounded to 10 MB
  it('rounds the estimate to 10 MB when it is shown', () => {
    expect([estimateMegabytes(7 * SLIDE_ESTIMATE_BYTES), estimateMegabytes(14 * MIB)]).toEqual([
      10, 10,
    ]);
    expect(estimateMegabytes(15 * MIB)).toBe(20);
    expect(estimateMegabytes(1504 * MIB)).toBe(1500);
  });

  it('shows at least 10 MB for a small non-empty estimate and 0 for nothing', () => {
    expect([estimateMegabytes(1), estimateMegabytes(0)]).toEqual([10, 0]);
  });
});
