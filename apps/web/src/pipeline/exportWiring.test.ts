import { AppError, type MediaItem, type TripPlan } from '@trip-pack/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { defaultExportName, runExport } from './exportWiring';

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
