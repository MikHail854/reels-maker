import {
  AppError,
  type Chapter,
  EMPTY_PLAN_OVERRIDES,
  IDENTITY_COLOR,
  type MediaItem,
  type TripPlan,
} from '@trip-pack/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { defaultExportName, runExport, saveCarouselJobs } from './exportWiring';

afterEach(() => {
  vi.restoreAllMocks();
});

function item(id: string, capturedAt: number, tzOffsetMin: number | null): MediaItem {
  return {
    id,
    kind: 'photo',
    format: 'jpeg',
    fileName: id,
    relativePath: id,
    sizeBytes: 1,
    width: 4,
    height: 3,
    capturedAt,
    capturedAtSource: 'exif',
    tzOffsetMin,
    gps: null,
    device: null,
    features: null,
  };
}

function planWith(itemIds: string[]): Pick<TripPlan, 'chapters'> {
  return {
    chapters: [
      {
        id: 'chapter:a',
        title: 't',
        place: null,
        dateFrom: 0,
        dateTo: 0,
        itemIds,
        videoIds: [],
        carousel: null,
        alternates: [],
      },
    ],
  };
}

describe('defaultExportName', () => {
  it('uses the local wall date of the capture place, not the browser zone (prd 2.4, T15)', () => {
    // 2026-07-13 22:30 UTC is already 14 July in UTC+3; 2026-07-16 21:00 UTC is 16 July in UTC−2.
    const items = [
      item('a', Date.UTC(2026, 6, 13, 22, 30), 180),
      item('b', Date.UTC(2026, 6, 16, 21), -120),
    ];

    const name = defaultExportName({ items, offsetResolver: () => 0 }, planWith(['a', 'b']));

    expect(name).toBe('Trip_2026-07-14_2026-07-16');
  });

  it('returns the bare prefix when the plan has no dated item', () => {
    expect(defaultExportName({ items: [], offsetResolver: () => 0 }, planWith([]))).toBe('Trip');
  });
});

/** A chapter starting at its only photo, with a one-slide carousel. */
function carouselChapter(id: string, title: string, photo: MediaItem): Chapter {
  return {
    id,
    title,
    place: null,
    dateFrom: photo.capturedAt,
    dateTo: photo.capturedAt,
    itemIds: [photo.id],
    videoIds: [],
    carousel: {
      coverId: photo.id,
      coverOptions: [photo.id],
      slides: [
        { itemId: photo.id, mode: 'fit', crop: { x: 0, y: 0, w: 1, h: 1 }, color: IDENTITY_COLOR },
      ],
    },
    alternates: [],
  };
}

describe('saveCarouselJobs', () => {
  // 2026-07-13 22:30 UTC at UTC+3 is 14 July 01:30 local — the same day as b (14 July 10:00 UTC).
  const a = item('a', Date.UTC(2026, 6, 13, 22, 30), 180);
  const b = item('b', Date.UTC(2026, 6, 14, 10), 0);
  const plan: TripPlan = {
    version: 1,
    seed: 1,
    look: 'natural',
    carouselSize: 10,
    format: '4:5',
    chapters: [carouselChapter('ca', 'Рим', a), carouselChapter('cb', 'Неаполь', b)],
    summary: null,
    excluded: [],
    undated: [],
    suspects: [],
  };

  it('numbers folders in publication order on the local day of each chapter (prd 3.22.7.3)', () => {
    // carouselOrder reorders within a day group: only when both chapters share the local day
    const overrides = { ...EMPTY_PLAN_OVERRIDES, carouselOrder: ['cb', 'ca'] };

    const jobs = saveCarouselJobs({ items: [a, b], offsetResolver: () => 0, overrides }, plan);

    expect(jobs.map((j) => j.folder)).toEqual(['01 Неаполь', '02 Рим']);
  });

  it('leaves out carousels excluded from saving and uses title overrides (prd 3.22.7.3)', () => {
    const overrides = {
      ...EMPTY_PLAN_OVERRIDES,
      carousels: { ca: { excludedFromExport: true }, cb: { title: 'Залив' } },
    };

    const jobs = saveCarouselJobs({ items: [a, b], offsetResolver: () => 0, overrides }, plan);

    expect(jobs.map((j) => j.folder)).toEqual(['01 Залив']);
  });
});

describe('runExport', () => {
  it('passes E_CANCELLED through unchanged (prd 3.12.3)', async () => {
    const cancelled = new AppError('E_CANCELLED');

    const error = await runExport(() => Promise.reject(cancelled)).catch((e: unknown) => e);

    expect(error).toBe(cancelled);
  });

  it('logs an unexpected export failure once with an error id (T15 note)', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const error = await runExport(() => Promise.reject(new Error('boom'))).catch((e: unknown) => e);

    expect((error as AppError).code).toBe('E_INTERNAL');
    expect((error as AppError).details?.errorId).toBeTypeOf('string');
    expect(log).toHaveBeenCalledTimes(1);
  });
});
