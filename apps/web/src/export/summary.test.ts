import { type Chapter, IDENTITY_COLOR, type Slide, type TripPlan } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import { type ExportChoice, exportSummary, sizeParts, writesOriginals } from './summary';

function slide(itemId: string): Slide {
  return {
    itemId,
    mode: 'crop',
    crop: { x: 0, y: 0, w: 1, h: 1 },
    color: IDENTITY_COLOR,
  };
}

function chapter(id: string, photos: string[], videos: string[], slides: number): Chapter {
  return {
    id,
    title: id,
    place: null,
    dateFrom: 0,
    dateTo: 0,
    itemIds: photos,
    videoIds: videos,
    carousel:
      slides === 0
        ? null
        : {
            coverOptions: [],
            coverId: photos[0] ?? '',
            slides: photos.slice(0, slides).map(slide),
          },
    alternates: [],
  };
}

/** Two chapters with carousels (3 + 2 slides), one without; summary of 2 slides. */
function plan(): TripPlan {
  return {
    version: 1,
    seed: 1,
    look: 'natural',
    carouselSize: 10,
    format: '4:5',
    chapters: [
      chapter('a', ['a1', 'a2', 'a3', 'a4'], ['av1'], 3),
      chapter('b', ['b1', 'b2'], [], 2),
      chapter('c', ['c1'], ['cv1', 'cv2'], 0),
    ],
    summary: {
      title: 'Итоги',
      carousel: { coverOptions: [], coverId: 'a1', slides: [slide('a1'), slide('b1')] },
      alternates: [],
    },
    excluded: [{ itemId: 'x', reason: 'blurry' }],
    undated: [],
    suspects: [],
  };
}

const ZIP: ExportChoice = { target: 'zip', originals: false, includeVideos: true };
const ZIP_ORIGINALS: ExportChoice = { ...ZIP, originals: true };
const DIR: ExportChoice = { target: 'directory', originals: true, includeVideos: true };

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

describe('exportSummary', () => {
  it('counts the summary and chapter carousels with their slides when exporting a ZIP', () => {
    // prd 2.4
    const summary = exportSummary(plan(), new Set(), ZIP);

    expect(summary).toEqual({
      carousels: 3,
      slides: 7,
      skippedCarousels: 0,
      originals: 0,
      originalsBytes: 0,
      zipParts: 1,
      files: 7,
    });
  });

  it('leaves out carousels excluded from export', () => {
    // prd 2.3 excludedFromExport
    const summary = exportSummary(plan(), new Set(['summary', 'a']), ZIP);

    expect([summary.carousels, summary.slides, summary.skippedCarousels]).toEqual([1, 2, 2]);
  });

  it('counts kept photos and videos of every chapter when originals go to a folder', () => {
    // prd 3.12.2: excluded items are never copied
    const summary = exportSummary(plan(), new Set(), DIR);

    expect([summary.originals, summary.files]).toEqual([10, 17]);
  });

  it('counts the originals when they go into a ZIP', () => {
    // prd 3.17.2: originals in the ZIP
    const summary = exportSummary(plan(), new Set(), ZIP_ORIGINALS);

    expect([summary.originals, summary.files]).toEqual([10, 17]);
  });

  it('counts kept photos only when videos are switched off', () => {
    // prd 2.4: videos toggle
    const summary = exportSummary(plan(), new Set(), { ...DIR, includeVideos: false });

    expect(summary.originals).toBe(7);
  });

  it('sums the sizes of the copied originals', () => {
    // prd 3.17.2: total size of the originals before saving
    const sizeOf = (id: string): number => (id.includes('v') ? 100 : 10);

    const summary = exportSummary(plan(), new Set(), DIR, sizeOf);

    expect(summary.originalsBytes).toBe(7 * 10 + 3 * 100);
  });

  it('estimates the ZIP parts from the originals size and the slides', () => {
    // prd 3.17.2: ≈ ceil((originalsBytes + slides · 3 MiB) / 1 GiB); 7 slides = 21 MiB
    const sizeOf = (): number => GIB / 5;

    const summary = exportSummary(plan(), new Set(), ZIP_ORIGINALS, sizeOf);

    expect(summary.zipParts).toBe(3);
  });

  it('reports one part when the originals are off', () => {
    // prd 3.17.2: slides are never split from part 1; 400 slides · 3 MiB > 1 GiB
    const slides = Array.from({ length: 400 }, (_, i) => slide(`s${String(i)}`));
    const many: TripPlan = {
      ...plan(),
      summary: {
        title: 'Итоги',
        carousel: { coverOptions: [], coverId: 's0', slides },
        alternates: [],
      },
    };

    const summary = exportSummary(many, new Set(), ZIP, () => GIB);

    expect([summary.slides, summary.zipParts]).toEqual([405, 1]);
  });

  it('reports one part when the target is a folder', () => {
    const summary = exportSummary(plan(), new Set(), DIR, () => GIB);

    expect(summary.zipParts).toBe(1);
  });
});

describe('writesOriginals', () => {
  it('writes originals into both targets when they are switched on', () => {
    // prd 3.17.2: the toggle is available for the ZIP too
    const off = writesOriginals(ZIP);

    const on = [writesOriginals(ZIP_ORIGINALS), writesOriginals(DIR)];

    expect([off, ...on]).toEqual([false, true, true]);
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
