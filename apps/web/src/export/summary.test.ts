import type { Chapter, Slide, TripPlan } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import { type ExportChoice, exportSummary, writesOriginals } from './summary';

function slide(itemId: string): Slide {
  return {
    itemId,
    mode: 'crop',
    crop: { x: 0, y: 0, w: 1, h: 1 },
    color: { wbGain: [1, 1, 1], exposureGain: 1 },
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

const ZIP: ExportChoice = { target: 'zip', originals: true, includeVideos: true };
const DIR: ExportChoice = { target: 'directory', originals: true, includeVideos: true };

describe('exportSummary', () => {
  it('counts the summary and chapter carousels with their slides when exporting a ZIP', () => {
    // prd 2.4
    const summary = exportSummary(plan(), new Set(), ZIP);

    expect(summary).toEqual({
      carousels: 3,
      slides: 7,
      skippedCarousels: 0,
      originals: 0,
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

  it('counts kept photos only when videos are switched off', () => {
    // prd 2.4: videos toggle
    const summary = exportSummary(plan(), new Set(), { ...DIR, includeVideos: false });

    expect(summary.originals).toBe(7);
  });
});

describe('writesOriginals', () => {
  it('writes originals only into a directory', () => {
    // prd 2.4: sorted originals only where showDirectoryPicker exists
    expect([writesOriginals(ZIP), writesOriginals(DIR)]).toEqual([false, true]);
  });
});
