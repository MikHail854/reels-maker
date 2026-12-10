import { AppError, isAppError } from '@trip-pack/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SLIDE_ESTIMATE_BYTES } from '../src/constants';
import type { ExportProgress } from '../src/entries';
import { type ZipExportOptions, type ZipPartStep, startZipExport } from '../src/exportTrip';
import { writeZip } from '../src/zip';
import {
  allClosed,
  bytesOf,
  fakePhoto,
  jobsOf,
  makePlan,
  mockDecoder,
  mockRenderer,
  overridesWith,
  readZip,
  rejection,
} from './helpers';

afterEach(() => {
  vi.restoreAllMocks();
});

const PLAN = makePlan(
  [
    {
      id: 'c1',
      title: 'Рим',
      photos: ['a1', 'a2', 'a3'],
      videos: ['v1'],
      slides: ['a1', 'a2', 'a3'],
    },
    { id: 'c2', title: 'Неаполь', photos: ['n1', 'n2', 'n3'], slides: ['n3', 'n2', 'n1'] },
  ],
  { summarySlides: ['a1', 'n3'], excluded: ['x1'] },
);
const SOURCES = new Map(['a1', 'a2', 'a3', 'n1', 'n2', 'n3'].map((id) => [id, fakePhoto(id)]));

function start(extra: Partial<ZipExportOptions> = {}): Promise<ZipPartStep> {
  return startZipExport({
    carousels: jobsOf(PLAN),
    look: PLAN.look,
    sources: SOURCES,
    tripName: 'Trip_2024-05-12_2024-05-13',
    renderer: mockRenderer(),
    decodeSource: mockDecoder().decode,
    ...extra,
  });
}

async function namesOf(step: ZipPartStep): Promise<string[]> {
  return readZip(await bytesOf(step.part.blob)).map((e) => e.name);
}

describe('startZipExport (one part)', () => {
  // prd 3.22.7.3: <TripName>/<NN title>/NN.jpg, no carousels/ or originals/ level
  it('produces a stored ZIP with one folder per carousel when everything fits', async () => {
    const step = await start();

    const entries = readZip(await bytesOf(step.part.blob));
    expect(step.part).toMatchObject({
      fileName: 'Trip_2024-05-12_2024-05-13.zip',
      fileCount: 8,
      index: 1,
      partCount: 1,
    });
    expect(step.next).toBeNull();
    expect(step.part.blob.type).toBe('application/zip');
    expect(entries.map((e) => e.name)).toEqual([
      'Trip_2024-05-12_2024-05-13/00 Итоги поездки/01.jpg',
      'Trip_2024-05-12_2024-05-13/00 Итоги поездки/02.jpg',
      'Trip_2024-05-12_2024-05-13/01 Рим/01.jpg',
      'Trip_2024-05-12_2024-05-13/01 Рим/02.jpg',
      'Trip_2024-05-12_2024-05-13/01 Рим/03.jpg',
      'Trip_2024-05-12_2024-05-13/02 Неаполь/01.jpg',
      'Trip_2024-05-12_2024-05-13/02 Неаполь/02.jpg',
      'Trip_2024-05-12_2024-05-13/02 Неаполь/03.jpg',
    ]);
    expect(entries.every((e) => e.method === 0 && e.crcOk && e.utf8)).toBe(true);
    expect(new TextDecoder().decode(entries[5]?.data)).toBe('jpeg:n3');
  });

  // prd 3.22.7.5: originals are dropped — only slides, never a video or an original file
  it('writes only rendered slides when the plan has videos and excluded items', async () => {
    const step = await start();

    const entries = readZip(await bytesOf(step.part.blob));
    expect(entries.every((e) => new TextDecoder().decode(e.data).startsWith('jpeg:'))).toBe(true);
    expect(entries.some((e) => e.name.includes('originals'))).toBe(false);
  });

  // prd 3.22.7.3: excluded-from-save carousels are skipped
  it('skips the carousels excluded from saving', async () => {
    const carousels = jobsOf(PLAN, overridesWith({ summary: { excludedFromExport: true } }));

    const step = await start({ carousels });

    expect((await namesOf(step)).map((n) => n.split('/')[1])).toEqual([
      '01 Рим',
      '01 Рим',
      '01 Рим',
      '02 Неаполь',
      '02 Неаполь',
      '02 Неаполь',
    ]);
  });

  // prd 3.12.3: progress done/total
  it('reports progress from 0 to the slide count when saving', async () => {
    const progress: ExportProgress[] = [];

    await start({ onProgress: (p) => progress.push(p) });

    expect(progress.map((p) => p.done)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(progress.every((p) => p.total === 8)).toBe(true);
  });

  // prd 3.22.7.4: <TripName> is editable, so it is sanitized for the file system
  it('sanitizes the trip name when it has forbidden characters', async () => {
    const step = await start({ tripName: 'Италия: 2024?' });

    expect(step.part.fileName).toBe('Италия_ 2024_.zip');
    expect((await namesOf(step))[0]).toBe('Италия_ 2024_/00 Итоги поездки/01.jpg');
  });

  // prd 3.12.3: cancel → E_CANCELLED
  it('rejects with E_CANCELLED and closes all bitmaps when cancelled mid-way', async () => {
    const controller = new AbortController();
    const decoder = mockDecoder();

    const error = await rejection(
      start({
        decodeSource: decoder.decode,
        signal: controller.signal,
        onProgress: (p) => {
          if (p.done === 2) controller.abort();
        },
      }),
    );

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
    expect(allClosed(decoder.bitmaps)).toBe(true);
  });

  it('rejects with E_CANCELLED when the signal is aborted before the start', async () => {
    const controller = new AbortController();
    controller.abort();

    const error = await rejection(start({ signal: controller.signal }));

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
  });

  // prd 3.12.4: decode failure → E_EXPORT_FAILED
  it('fails with decode_failed and closes every bitmap when a slide cannot be decoded', async () => {
    const renderer = mockRenderer();
    const decoder = mockDecoder({
      fail: (itemId) =>
        itemId === 'a2'
          ? new AppError('E_DECODE_FAILED', 'bad', { details: { itemId } })
          : undefined,
    });

    const error = await rejection(start({ renderer, decodeSource: decoder.decode }));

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

  // a File entry keeps its modification time (writer contract)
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

// --- ZIP parts (prd 3.22.7.5) --------------------------------------------------------------------

/**
 * Limit of 4 estimated slides: summary (2) + Рим (3) = 5 > 4 → part 1 = summary; part 2 = Рим (3);
 * Неаполь (3) would make 6 > 4 → part 3 = Неаполь.
 */
const SMALL_PART_BYTES = 4 * SLIDE_ESTIMATE_BYTES;

function startParts(extra: Partial<ZipExportOptions> = {}): Promise<ZipPartStep> {
  return start({ tripName: 'Trip', maxPartBytes: SMALL_PART_BYTES, ...extra });
}

/** Builds the next part; fails the test when there is none. */
function nextOf(step: ZipPartStep): NonNullable<ZipPartStep['next']> {
  if (step.next === null) throw new Error('expected another part');
  return step.next;
}

describe('startZipExport (parts)', () => {
  // prd 3.22.7.5: split at carousel boundaries, never inside a carousel
  it('puts whole carousels into each part when the archive is split', async () => {
    const first = await startParts();

    const second = await nextOf(first)();
    const third = await nextOf(second)();

    expect(await namesOf(first)).toEqual([
      'Trip/00 Итоги поездки/01.jpg',
      'Trip/00 Итоги поездки/02.jpg',
    ]);
    expect(await namesOf(second)).toEqual([
      'Trip/01 Рим/01.jpg',
      'Trip/01 Рим/02.jpg',
      'Trip/01 Рим/03.jpg',
    ]);
    expect(await namesOf(third)).toEqual([
      'Trip/02 Неаполь/01.jpg',
      'Trip/02 Неаполь/02.jpg',
      'Trip/02 Неаполь/03.jpg',
    ]);
    expect(third.next).toBeNull();
  });

  // prd 3.17.2: several parts → <TripName> — часть {k}.zip, part count known from part 1
  it('names and numbers every part when the archive is split', async () => {
    const first = await startParts();

    const second = await nextOf(first)();

    expect(first.part).toMatchObject({
      fileName: 'Trip — часть 1.zip',
      fileCount: 2,
      index: 1,
      partCount: 3,
    });
    expect(second.part).toMatchObject({ fileName: 'Trip — часть 2.zip', index: 2, partCount: 3 });
  });

  // prd 3.22.7.5: a single carousel larger than the limit gets its own part
  it('gives a carousel larger than the limit a part of its own', async () => {
    const first = await startParts({ maxPartBytes: SLIDE_ESTIMATE_BYTES });

    const second = await nextOf(first)();

    expect(first.part.fileCount).toBe(2);
    expect(second.part.fileCount).toBe(3);
    expect(second.part.partCount).toBe(3);
  });

  // prd 3.17.2 flow: each part renders only its own carousels, on demand
  it('renders only the carousels of the part being built', async () => {
    const renderer = mockRenderer();
    const first = await startParts({ renderer });
    const afterFirst = renderer.calls.length;

    await nextOf(first)();

    expect(afterFirst).toBe(2);
    expect(renderer.calls.slice(2).map((c) => c.slide.itemId)).toEqual(['a1', 'a2', 'a3']);
  });

  // prd 3.17.2: progress counts the slides of the current part
  it('reports progress of the current part when building part 2', async () => {
    const second: ExportProgress[] = [];
    const first = await startParts();

    await nextOf(first)({ onProgress: (p) => second.push(p) });

    expect(second.map((p) => [p.done, p.total])).toEqual([
      [0, 3],
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });

  // prd 3.17.2: cancel stops the current part → E_CANCELLED; the same part can be built again
  it('rejects with E_CANCELLED when part 2 is cancelled and rebuilds it on the next call', async () => {
    const first = await startParts();
    const next = nextOf(first);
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
    expect(await namesOf(retry)).toEqual([
      'Trip/01 Рим/01.jpg',
      'Trip/01 Рим/02.jpg',
      'Trip/01 Рим/03.jpg',
    ]);
  });

  // prd 3.12.4: a slide of part 2 that cannot be decoded → E_EXPORT_FAILED
  it('fails with decode_failed when a slide of part 2 cannot be decoded', async () => {
    const decoder = mockDecoder({
      fail: (itemId) => (itemId === 'a3' ? new AppError('E_DECODE_FAILED', 'bad') : undefined),
    });
    const first = await startParts({ decodeSource: decoder.decode });

    const error = await rejection(nextOf(first)());

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'decode_failed', itemId: 'a3', path: '01 Рим/03.jpg' },
    });
  });
});
