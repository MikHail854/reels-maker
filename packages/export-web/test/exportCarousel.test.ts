import { AppError, isAppError } from '@trip-pack/core';
import { afterEach, describe, expect, it } from 'vitest';

import type { ExportProgress } from '../src/entries';
import {
  type CarouselExportOptions,
  exportCarouselToDirectory,
  exportCarouselToZip,
  exportOneCarousel,
} from '../src/exportCarousel';
import type { CarouselJob } from '../src/exportCarousels';
import {
  FakeDirectory,
  allClosed,
  bytesOf,
  fakePhoto,
  jobsOf,
  makePlan,
  mockDecoder,
  mockRenderer,
  opfsTestDir,
  putFile,
  readZip,
  rejection,
  removeOpfsTestDir,
  snapshot,
  textOf,
} from './helpers';

const PLAN = makePlan(
  [
    { id: 'c1', title: 'Рим', photos: ['a1', 'a2', 'a3'], slides: ['a2', 'a1', 'a3'] },
    { id: 'c2', title: 'Неаполь', photos: ['n1'], slides: ['n1'] },
  ],
  { summarySlides: ['a2', 'n1'] },
);
const SOURCES = new Map(['a1', 'a2', 'a3', 'n1'].map((id) => [id, fakePhoto(id)]));

/** «01 Рим»: slides a2 (cover), a1, a3. */
const ROME = jobsOf(PLAN)[1] as CarouselJob;

function options(extra: Partial<CarouselExportOptions> = {}): CarouselExportOptions {
  return {
    job: ROME,
    look: PLAN.look,
    sources: SOURCES,
    renderer: mockRenderer(),
    decodeSource: mockDecoder().decode,
    ...extra,
  };
}

const created: FileSystemDirectoryHandle[] = [];

it('keeps a clip between photos with continuous numbering and a video MIME type', async () => {
  const slides = [...ROME.slides];
  slides.splice(1, 0, {
    itemId: 'movie',
    encodeClip: () => Promise.resolve(new Blob(['clip'], { type: 'video/mp4' })),
  });
  const files = await exportOneCarousel(options({ job: { ...ROME, slides } }));
  expect(files.map((file) => file.name)).toEqual(['01.jpg', '02.mp4', '03.jpg', '04.jpg']);
  expect(files[1]?.type).toBe('video/mp4');
  expect(await files[1]?.text()).toBe('clip');
});

async function testDir(label: string): Promise<FileSystemDirectoryHandle> {
  const dir = await opfsTestDir(label);
  created.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(created.splice(0).map((d) => removeOpfsTestDir(d)));
});

describe('exportOneCarousel', () => {
  // prd 3.22.7.1: Files NN.jpg in slide order (01 = cover), image/jpeg, for Web Share
  it('returns one JPEG File per slide named 01.jpg… in slide order', async () => {
    const files = await exportOneCarousel(options());

    expect(files.map((f) => [f.name, f.type])).toEqual([
      ['01.jpg', 'image/jpeg'],
      ['02.jpg', 'image/jpeg'],
      ['03.jpg', 'image/jpeg'],
    ]);
    expect(await Promise.all(files.map((f) => textOf(f)))).toEqual([
      'jpeg:a2',
      'jpeg:a1',
      'jpeg:a3',
    ]);
  });

  // prd 3.22.7.1: «Готовим {i}/{k}» — progress over the carousel's slides
  it('reports progress over the slides of the carousel', async () => {
    const progress: ExportProgress[] = [];

    await exportOneCarousel(options({ onProgress: (p) => progress.push(p) }));

    expect(progress.map((p) => [p.done, p.total])).toEqual([
      [0, 3],
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });

  // prd 3.12.3: cancel → E_CANCELLED, every bitmap closed
  it('rejects with E_CANCELLED and closes all bitmaps when cancelled mid-way', async () => {
    const controller = new AbortController();
    const decoder = mockDecoder();

    const error = await rejection(
      exportOneCarousel(
        options({
          decodeSource: decoder.decode,
          signal: controller.signal,
          onProgress: (p) => {
            if (p.done === 1) controller.abort();
          },
        }),
      ),
    );

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
    expect(allClosed(decoder.bitmaps)).toBe(true);
  });

  // prd 3.12.4: a slide that cannot be decoded → E_EXPORT_FAILED
  it('fails with decode_failed when a slide cannot be decoded', async () => {
    const decoder = mockDecoder({
      fail: (itemId) => (itemId === 'a1' ? new AppError('E_DECODE_FAILED', 'bad') : undefined),
    });

    const error = await rejection(exportOneCarousel(options({ decodeSource: decoder.decode })));

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'decode_failed', itemId: 'a1', path: '01 Рим/02.jpg' },
    });
  });
});

describe('exportCarouselToZip', () => {
  // prd 3.22.7.1: <NN title>.zip, stored, root folder <NN title>/
  it('packs the carousel into <NN title>.zip with a root folder of the same name', async () => {
    const result = await exportCarouselToZip(options());

    const entries = readZip(await bytesOf(result.blob));
    expect([result.fileName, result.fileCount]).toEqual(['01 Рим.zip', 3]);
    expect(entries.map((e) => e.name)).toEqual(['01 Рим/01.jpg', '01 Рим/02.jpg', '01 Рим/03.jpg']);
    expect(entries.every((e) => e.method === 0 && e.crcOk)).toBe(true);
  });

  // prd 3.12.3: cancel → E_CANCELLED
  it('rejects with E_CANCELLED when the signal is aborted before the start', async () => {
    const controller = new AbortController();
    controller.abort();

    const error = await rejection(exportCarouselToZip(options({ signal: controller.signal })));

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
  });
});

describe('exportCarouselToDirectory', () => {
  // prd 3.22.7.1 / 3.12.6: a new <NN title> sub-folder of the picked folder
  it('writes the slides into a new <NN title> folder of the picked directory', async () => {
    const dir = await testDir('one');

    const result = await exportCarouselToDirectory({ ...options(), directory: dir });

    const after = await snapshot(dir);
    expect(result).toEqual({ folderName: '01 Рим', fileCount: 3 });
    expect([...after.keys()].sort()).toEqual([
      '01 Рим',
      '01 Рим/01.jpg',
      '01 Рим/02.jpg',
      '01 Рим/03.jpg',
    ]);
  });

  // prd 3.12.6: a taken name gets " (2)"; existing files are never touched
  it('adds " (2)" and leaves the existing folder unchanged when <NN title> exists', async () => {
    const dir = await testDir('taken');
    const existing = await dir.getDirectoryHandle('01 Рим', { create: true });
    await putFile(existing, '01.jpg', 'user photo');
    const before = await snapshot(dir);

    const result = await exportCarouselToDirectory({ ...options(), directory: dir });

    const after = await snapshot(dir);
    expect(result.folderName).toBe('01 Рим (2)');
    expect(new Map([...after].filter(([p]) => !p.startsWith('01 Рим (2)')))).toEqual(before);
    expect(after.get('01 Рим (2)/01.jpg')).toMatch(/^\d+:/);
  });

  // prd 3.12.3–3.12.4: the folder holding the partial files is reported
  it('adds the folder name to E_EXPORT_FAILED when a write fails', async () => {
    const parent = new FakeDirectory('root', { write: 'QuotaExceededError' });

    const error = await rejection(
      exportCarouselToDirectory({ ...options(), directory: parent.asHandle() }),
    );

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'quota', folderName: '01 Рим' },
    });
  });

  // prd 3.12.3: cancel → E_CANCELLED with the folder, written files stay
  it('rejects with E_CANCELLED and keeps the written slides when cancelled', async () => {
    const dir = await testDir('cancel');
    const controller = new AbortController();

    const error = await rejection(
      exportCarouselToDirectory({
        ...options({
          signal: controller.signal,
          onProgress: (p) => {
            if (p.done === 1) controller.abort();
          },
        }),
        directory: dir,
      }),
    );

    const after = await snapshot(dir);
    expect(error).toMatchObject({ code: 'E_CANCELLED', details: { folderName: '01 Рим' } });
    expect(after.has('01 Рим/01.jpg')).toBe(true);
    expect(after.has('01 Рим/03.jpg')).toBe(false);
  });
});
