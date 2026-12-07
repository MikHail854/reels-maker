import { AppError, isAppError } from '@trip-pack/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ExportProgress } from '../src/entries';
import { type ZipPartStep, exportTripToZip, startZipExport } from '../src/exportTrip';
import type { ExportSource } from '../src/sources';
import { writeZip } from '../src/zip';
import {
  allClosed,
  bytesOf,
  fakePhoto,
  fakeVideo,
  makePlan,
  mockDecoder,
  mockRenderer,
  readZip,
  rejection,
} from './helpers';

afterEach(() => {
  vi.restoreAllMocks();
});

const PLAN = makePlan(
  [
    { id: 'c1', title: 'Рим', photos: ['a1', 'a2', 'a3'], slides: ['a1', 'a2', 'a3'] },
    { id: 'c2', title: 'Неаполь', photos: ['n1', 'n2', 'n3'], slides: ['n3', 'n2', 'n1'] },
  ],
  { summarySlides: ['a1', 'n3'] },
);
const SOURCES = new Map(['a1', 'a2', 'a3', 'n1', 'n2', 'n3'].map((id) => [id, fakePhoto(id)]));

describe('exportTripToZip', () => {
  // prd 2.4 / 3.12.1: one stored ZIP, <TripName>/carousels/NN_<title>/NN.jpg
  it('produces a stored ZIP with the carousel tree when the plan has carousels', async () => {
    const result = await exportTripToZip({
      plan: PLAN,
      sources: SOURCES,
      tripName: 'Trip_2024-05-12_2024-05-13',
      renderer: mockRenderer(),
      decodeSource: mockDecoder().decode,
    });

    const entries = readZip(await bytesOf(result.blob));
    expect(result.fileName).toBe('Trip_2024-05-12_2024-05-13.zip');
    expect(result.blob.type).toBe('application/zip');
    expect(entries.map((e) => e.name)).toEqual([
      'Trip_2024-05-12_2024-05-13/carousels/00_Итоги поездки/01.jpg',
      'Trip_2024-05-12_2024-05-13/carousels/00_Итоги поездки/02.jpg',
      'Trip_2024-05-12_2024-05-13/carousels/01_Рим/01.jpg',
      'Trip_2024-05-12_2024-05-13/carousels/01_Рим/02.jpg',
      'Trip_2024-05-12_2024-05-13/carousels/01_Рим/03.jpg',
      'Trip_2024-05-12_2024-05-13/carousels/02_Неаполь/01.jpg',
      'Trip_2024-05-12_2024-05-13/carousels/02_Неаполь/02.jpg',
      'Trip_2024-05-12_2024-05-13/carousels/02_Неаполь/03.jpg',
    ]);
    expect(entries.every((e) => e.method === 0 && e.crcOk && e.utf8)).toBe(true);
    expect(new TextDecoder().decode(entries[5]?.data)).toBe('jpeg:n3');
  });

  // prd 3.12.3: progress done/total
  it('reports progress from 0 to the slide count when exporting', async () => {
    const progress: ExportProgress[] = [];

    await exportTripToZip({
      plan: PLAN,
      sources: SOURCES,
      tripName: 'T',
      renderer: mockRenderer(),
      decodeSource: mockDecoder().decode,
      onProgress: (p) => progress.push(p),
    });

    expect(progress[0]).toEqual({ done: 0, total: 8 });
    expect(progress.at(-1)).toEqual({ done: 8, total: 8 });
    expect(progress.map((p) => p.done)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  // prd 2.4: <TripName> is editable, so it is sanitized for the file system
  it('sanitizes the trip name when it has forbidden characters', async () => {
    const result = await exportTripToZip({
      plan: PLAN,
      sources: SOURCES,
      tripName: 'Италия: 2024?',
      renderer: mockRenderer(),
      decodeSource: mockDecoder().decode,
      skipCarousels: new Set(['summary', 'c2']),
    });

    const entries = readZip(await bytesOf(result.blob));
    expect(result.fileName).toBe('Италия_ 2024_.zip');
    expect(entries[0]?.name).toBe('Италия_ 2024_/carousels/01_Рим/01.jpg');
  });

  // prd 3.12.3: cancel → E_CANCELLED
  it('rejects with E_CANCELLED and closes all bitmaps when cancelled mid-way', async () => {
    const controller = new AbortController();
    const decoder = mockDecoder();

    const error = await rejection(
      exportTripToZip({
        plan: PLAN,
        sources: SOURCES,
        tripName: 'T',
        renderer: mockRenderer(),
        decodeSource: decoder.decode,
        signal: controller.signal,
        onProgress: (p) => {
          if (p.done === 2) controller.abort();
        },
      }),
    );

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
    expect(decoder.bitmaps.every((b) => b.width === 0)).toBe(true);
  });

  it('rejects with E_CANCELLED when the signal is aborted before the start', async () => {
    const controller = new AbortController();
    controller.abort();

    const error = await rejection(
      exportTripToZip({
        plan: PLAN,
        sources: SOURCES,
        tripName: 'T',
        renderer: mockRenderer(),
        decodeSource: mockDecoder().decode,
        signal: controller.signal,
      }),
    );

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
  });
});

// prd 3.12.4: decode/encode failure → E_EXPORT_FAILED
describe('exportTripToZip failures', () => {
  it('fails with decode_failed and closes every bitmap when a slide cannot be decoded', async () => {
    const renderer = mockRenderer();
    const decoder = mockDecoder({
      fail: (itemId) =>
        itemId === 'a2'
          ? new AppError('E_DECODE_FAILED', 'bad', { details: { itemId } })
          : undefined,
    });

    const error = await rejection(
      exportTripToZip({
        plan: PLAN,
        sources: SOURCES,
        tripName: 'T',
        renderer,
        decodeSource: decoder.decode,
      }),
    );

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'decode_failed', itemId: 'a2' },
    });
    expect(allClosed(decoder.bitmaps)).toBe(true);
    expect(renderer.inFlight()).toBe(0);
  });
});

describe('writeZip', () => {
  // prd 3.12.4: write failure → E_EXPORT_FAILED with the reason
  it('maps an unreadable entry stream to E_EXPORT_FAILED source_unreadable', async () => {
    const unreadable = {
      stream: () =>
        new ReadableStream({
          start: (c) => c.error(new DOMException('changed', 'NotReadableError')),
        }),
      size: 10,
      type: '',
    } as unknown as Blob;

    const error = await rejection(
      writeZip([{ path: ['x.jpg'], data: unreadable }], 'T', {
        signal: new AbortController().signal,
      }),
    );

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'source_unreadable', target: 'zip', path: 'x.jpg' },
    });
  });

  // prd 3.17.2: originals are copied unchanged — their modification time too
  it('stores the modification time of a File entry', async () => {
    const time = new Date(2020, 4, 17, 10, 30, 20);
    const file = new File(['x'], 'IMG_1.jpg', { lastModified: time.getTime() });

    const blob = await writeZip([{ path: ['IMG_1.jpg'], data: file }], 'T', {
      signal: new AbortController().signal,
    });

    const [entry] = readZip(await bytesOf(blob));
    expect(entry?.dosDate).toBe(((2020 - 1980) << 9) | (5 << 5) | 17);
    expect(entry?.dosTime).toBe((10 << 11) | (30 << 5) | (20 >> 1));
  });

  // prd 3.12.4: the archive stream itself fails (e.g. the Blob store is full)
  it('maps a failure of the archive stream to E_EXPORT_FAILED write_failed', async () => {
    vi.spyOn(Response.prototype, 'blob').mockRejectedValue(new TypeError('Failed to fetch'));

    const error = await rejection(
      writeZip([{ path: ['x.jpg'], data: new Blob(['x']) }], 'T', {
        signal: new AbortController().signal,
      }),
    );

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'write_failed', target: 'zip' },
    });
  });

  // prd 3.12.4: an error raised by the entry producer wins over the stream error
  it('rethrows the producer error when the entry source fails', async () => {
    async function* entries() {
      yield* [];
      await Promise.resolve();
      throw new AppError('E_OUT_OF_MEMORY', 'oom');
    }

    const error = await rejection(
      writeZip(entries(), 'T', { signal: new AbortController().signal }),
    );

    expect(isAppError(error) && error.code).toBe('E_OUT_OF_MEMORY');
  });
});

// --- ZIP parts (prd 3.17.2) ----------------------------------------------------------------------

/** c1: 1 slide `jpeg:a1` (7 B); originals a1 a2 a3 | n1 n2 v1, 8 B each (`photo:xx` / `video:v1`). */
const PARTS_PLAN = makePlan([
  { id: 'c1', title: 'Рим', photos: ['a1', 'a2', 'a3'], slides: ['a1'] },
  { id: 'c2', title: 'Неаполь', photos: ['n1', 'n2'], videos: ['v1'] },
]);

function partsSources(overrides: Record<string, ExportSource> = {}): Map<string, ExportSource> {
  const map = new Map(['a1', 'a2', 'a3', 'n1', 'n2'].map((id) => [id, fakePhoto(id)]));
  map.set('v1', fakeVideo('v1'));
  for (const [id, source] of Object.entries(overrides)) map.set(id, source);
  return map;
}

/** Limit 24 B: part 1 = slide 7 + a1 + a2 = 23; part 2 = a3 n1 n2 = 24 (exactly); part 3 = v1. */
const SMALL_PART_BYTES = 24;

function startParts(
  renderer = mockRenderer(),
  extra: Partial<Parameters<typeof startZipExport>[0]> = {},
): Promise<ZipPartStep> {
  return startZipExport({
    plan: PARTS_PLAN,
    sources: partsSources(),
    tripName: 'Trip',
    renderer,
    decodeSource: mockDecoder().decode,
    originals: { includeVideos: true },
    maxPartBytes: SMALL_PART_BYTES,
    ...extra,
  });
}

async function namesOf(step: ZipPartStep): Promise<string[]> {
  return readZip(await bytesOf(step.part.blob)).map((e) => e.name);
}

/** Builds the next part; fails the test when there is none. */
function nextOf(step: ZipPartStep): NonNullable<ZipPartStep['next']> {
  if (step.next === null) throw new Error('expected another part');
  return step.next;
}

describe('startZipExport', () => {
  // prd 3.17.2: part 1 = all slides, then originals while they fit
  it('puts the slides and the first originals into part 1 when the archive is split', async () => {
    const step = await startParts();

    expect(await namesOf(step)).toEqual([
      'Trip/carousels/01_Рим/01.jpg',
      'Trip/originals/01_Рим/a1',
      'Trip/originals/01_Рим/a2',
    ]);
    expect(step.part).toMatchObject({
      fileName: 'Trip — часть 1.zip',
      fileCount: 3,
      index: 1,
      partCount: 3,
    });
  });

  // prd 3.17.2: standalone parts with the same root folder, originals chapter by chapter
  it('builds the remaining originals into later parts with the same root folder', async () => {
    const first = await startParts();

    const second = await nextOf(first)();
    const third = await nextOf(second)();

    expect(await namesOf(second)).toEqual([
      'Trip/originals/01_Рим/a3',
      'Trip/originals/02_Неаполь/n1',
      'Trip/originals/02_Неаполь/n2',
    ]);
    expect(await namesOf(third)).toEqual(['Trip/originals/02_Неаполь/v1']);
    expect([second.part.fileName, third.part.fileName]).toEqual([
      'Trip — часть 2.zip',
      'Trip — часть 3.zip',
    ]);
    expect([second.part.index, third.part.index, third.part.partCount]).toEqual([2, 3, 3]);
    expect(third.next).toBeNull();
  });

  // prd 3.17.2 / 3.12.2: originals copied byte for byte, stored
  it('copies the originals byte for byte when they are put into the ZIP', async () => {
    const sources = partsSources();

    const step = await startParts(mockRenderer(), { sources, maxPartBytes: 1024 });

    const entries = readZip(await bytesOf(step.part.blob));
    const a2 = entries.find((e) => e.name === 'Trip/originals/01_Рим/a2');
    const source = sources.get('a2')?.file as File;
    expect(a2?.data).toEqual(await bytesOf(source));
    expect(entries.every((e) => e.method === 0 && e.crcOk)).toBe(true);
  });

  // prd 3.17.2: one part → <TripName>.zip
  it('names the archive <TripName>.zip and has no next part when everything fits', async () => {
    const step = await startParts(mockRenderer(), { maxPartBytes: 1024 });

    expect(step.part).toMatchObject({ fileName: 'Trip.zip', fileCount: 7, partCount: 1 });
    expect(step.next).toBeNull();
  });

  // prd 2.4: «вместе с видео» off → no videos
  it('leaves the videos out when includeVideos is off', async () => {
    const step = await startParts(mockRenderer(), {
      originals: { includeVideos: false },
      maxPartBytes: 1024,
    });

    expect(await namesOf(step)).not.toContain('Trip/originals/02_Неаполь/v1');
    expect(step.part.fileCount).toBe(6);
  });

  // prd 3.17.2: progress counts the files of the current part
  it('reports progress of the current part when building parts 1 and 2', async () => {
    const first: ExportProgress[] = [];
    const second: ExportProgress[] = [];

    const step = await startParts(mockRenderer(), { onProgress: (p) => first.push(p) });
    await nextOf(step)({ onProgress: (p) => second.push(p) });

    expect(first.at(-1)).toEqual({ done: 3, total: 3 });
    expect(second.map((p) => [p.done, p.total])).toEqual([
      [0, 3],
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });

  // prd 3.17.2: only part 1 renders slides
  it('does not render again when building later parts', async () => {
    const renderer = mockRenderer();
    const step = await startParts(renderer);

    await nextOf(step)();

    expect(renderer.calls).toHaveLength(1);
  });

  // prd 3.17.2: cancel stops the current part → E_CANCELLED; the same part can be built again
  it('rejects with E_CANCELLED when part 2 is cancelled and rebuilds it on the next call', async () => {
    const step = await startParts();
    const next = nextOf(step);
    const controller = new AbortController();

    const error = await rejection(
      next({
        signal: controller.signal,
        onProgress: (p) => {
          if (p.done === 1) controller.abort();
        },
      }),
    );
    const retry = await next();

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
    expect(retry.part.fileCount).toBe(3);
  });

  // prd 3.12.4: an unreadable original → E_EXPORT_FAILED with its path
  it('fails with source_unreadable and the path when an original of part 2 cannot be read', async () => {
    const broken = {
      name: 'n2',
      size: 8,
      type: '',
      stream: () =>
        new ReadableStream({
          start: (c) => c.error(new DOMException('changed', 'NotReadableError')),
        }),
    } as unknown as File;
    const sources = partsSources({ n2: { ...fakePhoto('n2'), file: broken } });
    const step = await startParts(mockRenderer(), { sources });

    const error = await rejection(nextOf(step)());

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'source_unreadable', path: 'originals/02_Неаполь/n2' },
    });
  });
});
