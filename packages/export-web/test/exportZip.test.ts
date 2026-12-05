import { AppError, isAppError } from '@trip-pack/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ExportProgress } from '../src/entries';
import { exportTripToZip } from '../src/exportTrip';
import { writeZip } from '../src/zip';
import {
  allClosed,
  bytesOf,
  fakePhoto,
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
