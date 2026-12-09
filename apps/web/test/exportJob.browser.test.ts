/**
 * ZIP export job (prd 3.17.2): part 1 downloads right away; each further part is built by
 * `nextPart` («Подготовить часть {k}») and downloaded only by `download` («Скачать часть {k}», a
 * fresh click). The built part is the only one held and is tracked, so a reset releases it; file
 * counts add up over the parts. export-web's `startZipExport` is replaced by a fake part chain (its
 * splitting is covered in export-web); the download helper is mocked.
 */
import { AppError, isAppError, parseTripPlan } from '@trip-pack/core';
import type * as ExportWeb from '@trip-pack/export-web';
import type { ZipPartStep } from '@trip-pack/export-web';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  type ExportJobResult,
  type NextPartInput,
  type PreparedZipPart,
  runExportJob,
} from '../src/export/exportJob';

const { startZipExport, downloadBlob } = vi.hoisted(() => ({
  startZipExport: vi.fn(),
  downloadBlob: vi.fn((_blob: Blob, _name: string) => () => undefined),
}));
vi.mock('../src/export/download', () => ({ downloadBlob }));
vi.mock('@trip-pack/export-web', async (importOriginal) => ({
  ...(await importOriginal<typeof ExportWeb>()),
  startZipExport,
}));

const PLAN = parseTripPlan({
  version: 1,
  seed: 1,
  look: 'natural',
  carouselSize: 10,
  format: '4:5',
  chapters: [],
  summary: null,
  excluded: [],
  undated: [],
  suspects: [],
});

/** Fake chain of `count` parts with 2 files each; part 2 fails with `failPart2` when given. */
function partChain(count: number, failPart2?: AppError): ZipPartStep {
  const step = (index: number): ZipPartStep => ({
    part: {
      blob: new Blob([`part${String(index)}`]),
      fileName: `T — часть ${String(index)}.zip`,
      fileCount: 2,
      index,
      partCount: count,
    },
    next:
      index === count
        ? null
        : (options) => {
            options?.onProgress?.({ done: 0, total: 2 });
            if (index + 1 === 2 && failPart2 !== undefined) return Promise.reject(failPart2);
            return Promise.resolve(step(index + 1));
          },
  });
  return step(1);
}

/** Job input whose `trackResource` behaves like the store's: a set of disposers. */
function input(): NextPartInput & { readonly tracked: Set<() => void> } {
  const tracked = new Set<() => void>();
  return {
    tracked,
    signal: new AbortController().signal,
    onProgress: () => undefined,
    trackResource: (dispose) => {
      tracked.add(dispose);
      return () => {
        tracked.delete(dispose);
      };
    },
  };
}

/** Store `reset`: runs every tracked disposer. */
function reset(tracked: Set<() => void>): void {
  [...tracked].forEach((dispose) => {
    dispose();
  });
}

function start(base = input()): Promise<ExportJobResult> {
  return runExportJob({
    session: { items: [], ingest: { files: new Map() } } as never,
    applied: { plan: PLAN, skipCarousels: [] },
    tripName: 'T',
    destination: { kind: 'zip', originals: { includeVideos: true } },
    ...base,
  });
}

function zip(result: ExportJobResult): Extract<ExportJobResult, { kind: 'zip' }> {
  if (result.kind !== 'zip') throw new Error('expected a ZIP result');
  return result;
}

/** Builds the next part without downloading it; fails the test when there is none. */
function prepare(
  result: Extract<ExportJobResult, { kind: 'zip' }>,
  base = input(),
): Promise<PreparedZipPart> {
  if (result.nextPart === null) throw new Error('expected another part');
  return result.nextPart(base);
}

/** Builds and then downloads the next part (two clicks in the UI). */
async function nextOf(result: Extract<ExportJobResult, { kind: 'zip' }>) {
  return zip((await prepare(result)).download());
}

afterEach(() => {
  vi.restoreAllMocks();
  startZipExport.mockReset();
  downloadBlob.mockClear();
});

describe('runExportJob ZIP parts', () => {
  // prd 3.17.2: part 1 on «Сохранить», each next part prepared and downloaded on demand
  it('downloads part 1 at once and each next part when it is prepared and downloaded', async () => {
    startZipExport.mockResolvedValue(partChain(3));
    const base = input();

    const first = zip(await start(base));
    const second = await nextOf(first);
    const third = await nextOf(second);

    expect(startZipExport).toHaveBeenCalledWith(
      expect.objectContaining({ originals: { includeVideos: true }, tripName: 'T' }),
    );
    expect(downloadBlob.mock.calls.map((call) => call[1])).toEqual([
      'T — часть 1.zip',
      'T — часть 2.zip',
      'T — часть 3.zip',
    ]);
    expect([first.part.index, second.part.index, third.part.index]).toEqual([1, 2, 3]);
    expect(third.totalFiles).toBe(6);
    expect(third.nextPart).toBeNull();
    expect(base.tracked.size).toBeGreaterThan(0);
  });

  // prd 3.17.2: the download starts only from «Скачать часть {k}» (fresh user activation)
  it('does not download a prepared part until download is called', async () => {
    startZipExport.mockResolvedValue(partChain(2));
    const first = zip(await start());

    const prepared = await prepare(first);

    expect(prepared.part).toEqual({
      index: 2,
      partCount: 2,
      fileName: 'T — часть 2.zip',
      fileCount: 2,
    });
    expect(downloadBlob).toHaveBeenCalledTimes(1);
  });

  // prd 3.17.2 / 3.13: only the built part is held, and a reset releases it
  it('releases the held part when the app is reset before its download', async () => {
    startZipExport.mockResolvedValue(partChain(2));
    const first = zip(await start());
    const base = input();
    const prepared = await prepare(first, base);

    reset(base.tracked);
    const error = (() => {
      try {
        prepared.download();
      } catch (e) {
        return e;
      }
      return null;
    })();

    expect(isAppError(error) && error.code).toBe('E_INTERNAL');
    expect(downloadBlob).toHaveBeenCalledTimes(1);
  });

  it('stops tracking the held part when its download starts', async () => {
    startZipExport.mockResolvedValue(partChain(2));
    const first = zip(await start());
    const base = input();
    const prepared = await prepare(first, base);
    const heldBefore = base.tracked.size;

    prepared.download();

    expect([heldBefore, base.tracked.size]).toEqual([1, 1]); // hold untracked, download URL tracked
    expect(downloadBlob).toHaveBeenCalledTimes(2);
  });

  // prd 3.17.2: cancel of a part → E_CANCELLED; part 1 stays downloaded
  it('rejects with E_CANCELLED when preparing part 2 is cancelled', async () => {
    startZipExport.mockResolvedValue(partChain(2, new AppError('E_CANCELLED', 'stop')));
    const first = zip(await start());

    const error = await prepare(first).catch((e: unknown) => e);

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
    expect(downloadBlob).toHaveBeenCalledTimes(1);
  });
});
