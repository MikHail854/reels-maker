import { isAppError } from '@trip-pack/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_NAME_SUFFIX } from '../src/constants';
import {
  DirectoryWriter,
  createTripFolder,
  pickExportDirectory,
  supportsDirectoryExport,
} from '../src/directory';
import type { ExportProgress } from '../src/entries';
import { exportTripToDirectory } from '../src/exportTrip';
import { withSuffix } from '../src/naming';
import type { ExportSource } from '../src/sources';
import {
  FakeDirectory,
  FakeFile,
  fakePhoto,
  makeJpeg,
  makePlan,
  mockDecoder,
  mockRenderer,
  opfsTestDir,
  putFile,
  rejection,
  removeOpfsTestDir,
  sha256,
  snapshot,
  textOf,
} from './helpers';

const created: FileSystemDirectoryHandle[] = [];

async function testDir(label: string): Promise<FileSystemDirectoryHandle> {
  const dir = await opfsTestDir(label);
  created.push(dir);
  return dir;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(created.splice(0).map((d) => removeOpfsTestDir(d)));
});

const never = new AbortController().signal;

function write(root: FakeDirectory | FileSystemDirectoryHandle, path: string[], data: Blob) {
  const handle = root instanceof FakeDirectory ? root.asHandle() : root;
  return new DirectoryWriter(handle).write({ path, data }, never);
}

describe('createTripFolder', () => {
  // prd 3.12.6: only a new <TripName> sub-folder
  it('creates the trip folder with the given name when it is free', async () => {
    const parent = await testDir('free');

    const { name } = await createTripFolder(parent, 'Trip_A', never);

    expect(name).toBe('Trip_A');
    expect(await snapshot(parent)).toEqual(new Map([['Trip_A', 'dir']]));
  });

  // prd 3.12.6: existing name → " (2)", " (3)"…
  it('adds " (2)" and " (3)" when the folder name and the next one are taken', async () => {
    const parent = await testDir('taken');
    await parent.getDirectoryHandle('trip_a', { create: true }); // case-insensitive clash
    await putFile(parent, 'Trip_A (2)', 'a file blocks this name');

    const { name } = await createTripFolder(parent, 'Trip_A', never);

    expect(name).toBe('Trip_A (3)');
  });

  // prd 3.12.6: a folder created by someone else between the check and the create is not used
  it('moves on to the next suffix when the folder appears concurrently with content', async () => {
    const parent = new FakeDirectory('root', { racing: new Set(['Trip_A']) });

    const { name } = await createTripFolder(parent.asHandle(), 'Trip_A', never);

    expect(name).toBe('Trip_A (2)');
    const theirs = parent.children.get('Trip_A') as FakeDirectory;
    expect([...theirs.children.keys()]).toEqual(['theirs.txt']);
  });

  // prd 3.12.6 / 3.12.4: never write into a foreign folder, even when every suffix is taken
  it('fails with name_exhausted when every suffix up to the limit is taken', async () => {
    const names = [
      'T',
      ...Array.from({ length: MAX_NAME_SUFFIX - 1 }, (_, i) => withSuffix('T', i + 2, 'folder')),
    ];
    const parent = new FakeDirectory('root', { racing: new Set(names) });

    const error = await rejection(createTripFolder(parent.asHandle(), 'T', never));

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'name_exhausted', path: 'T' },
    });
  });

  // prd 3.12.4: permission failure
  it('maps a permission failure to E_EXPORT_FAILED with reason permission', async () => {
    const parent = new FakeDirectory('root', { createDir: 'NotAllowedError' });

    const error = await rejection(createTripFolder(parent.asHandle(), 'T', never));

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'permission', path: 'T' },
    });
  });
});

describe('DirectoryWriter', () => {
  // prd 3.12.6: existing files are never overwritten
  it('refuses to open an existing file and leaves it unchanged', async () => {
    const root = await testDir('exists');
    await putFile(root, 'x.jpg', 'original bytes');

    const error = await rejection(write(root, ['x.jpg'], new Blob(['new'])));

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'file_exists', path: 'x.jpg' },
    });
    expect(await textOf(await (await root.getFileHandle('x.jpg')).getFile())).toBe(
      'original bytes',
    );
  });

  // prd 3.12.6: a folder with the target name is not replaced either
  it('refuses a target name that is an existing folder', async () => {
    const root = await testDir('folder-clash');
    await root.getDirectoryHandle('01.jpg', { create: true });

    const error = await rejection(write(root, ['01.jpg'], new Blob(['x'])));

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'file_exists', path: '01.jpg' },
    });
  });

  // prd 3.12.4: an unexpected error of the existence check is mapped, not swallowed
  it('maps a non-NotFound error of the existence check to E_EXPORT_FAILED', async () => {
    const root = new FakeDirectory('root');
    root.getFileHandle = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));

    const error = await rejection(write(root, ['a.jpg'], new Blob(['x'])));

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'permission', path: 'a.jpg' },
    });
  });

  // prd 3.12.4: a failed folder creation is retried by the next file, not cached
  it('retries creating a sub-folder after a failed attempt', async () => {
    const root = new FakeDirectory('root');
    const create = root.getDirectoryHandle.bind(root);
    let calls = 0;
    root.getDirectoryHandle = (name, options) => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new DOMException('busy', 'NotAllowedError'))
        : create(name, options);
    };
    const writer = new DirectoryWriter(root.asHandle());

    const first = await rejection(
      writer.write({ path: ['sub', 'a.jpg'], data: new Blob(['a']) }, never),
    );
    await writer.write({ path: ['sub', 'b.jpg'], data: new Blob(['b']) }, never);

    expect(isAppError(first) && first.details?.reason).toBe('permission');
    expect([...(root.children.get('sub') as FakeDirectory).children.keys()]).toEqual(['b.jpg']);
  });

  // prd 3.12.4: write failure → E_EXPORT_FAILED with reason
  it('maps a quota failure to E_EXPORT_FAILED and writes nothing', async () => {
    const root = new FakeDirectory('root', { write: 'QuotaExceededError' });

    const error = await rejection(write(root, ['carousels', '01_A', '01.jpg'], new Blob(['jpeg'])));

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'quota', path: 'carousels/01_A/01.jpg' },
    });
    const folder = root.children.get('carousels') as FakeDirectory;
    const file = (folder.children.get('01_A') as FakeDirectory).children.get('01.jpg');
    expect(file instanceof FakeFile && file.chunks).toEqual([]);
  });

  // prd 3.12.6: a file created concurrently after the existence check is never overwritten
  it('refuses a file that appears concurrently with content and keeps its bytes', async () => {
    const root = new FakeDirectory('root', { racing: new Set(['01.jpg']) });

    const error = await rejection(write(root, ['01.jpg'], new Blob(['ours'])));

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'file_exists', path: '01.jpg' },
    });
    const file = root.children.get('01.jpg') as FakeFile;
    expect(await (await file.getFile()).text()).toBe('theirs');
  });

  // prd 3.12.4: a browser-side AbortError while writing is a failure, not a user cancel
  it('maps a write-path AbortError to E_EXPORT_FAILED write_failed when not cancelled', async () => {
    const root = new FakeDirectory('root', { write: 'AbortError' });

    const error = await rejection(write(root, ['a.jpg'], new Blob(['x'])));

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'write_failed', path: 'a.jpg' },
    });
  });

  // prd 3.12.4
  it('maps a TypeError of the file system (invalid name) to E_EXPORT_FAILED write_failed', async () => {
    const root = new FakeDirectory('root');
    root.getFileHandle = () => Promise.reject(new TypeError('Name is not allowed.'));

    const error = await rejection(write(root, ['a.jpg'], new Blob(['x'])));

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'write_failed', path: 'a.jpg' },
    });
  });

  // prd 3.12.4: an original that changed after picking
  it('maps an unreadable source to E_EXPORT_FAILED with reason source_unreadable', async () => {
    const root = await testDir('unreadable');
    const unreadable = {
      stream: () =>
        new ReadableStream({
          start: (c) => c.error(new DOMException('changed', 'NotReadableError')),
        }),
    } as unknown as Blob;

    const error = await rejection(write(root, ['a.jpg'], unreadable));

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'source_unreadable', path: 'a.jpg' },
    });
  });
});

// prd 2.4 / 3.12.1: directory export exists only with showDirectoryPicker
describe('pickExportDirectory', () => {
  it('reports no directory support when showDirectoryPicker is missing', () => {
    vi.stubGlobal('showDirectoryPicker', undefined);

    expect(supportsDirectoryExport()).toBe(false);
  });

  it('fails with no_directory_api when showDirectoryPicker is missing', async () => {
    vi.stubGlobal('showDirectoryPicker', undefined);

    const error = await rejection(pickExportDirectory());

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'no_directory_api' },
    });
  });

  // prd 3.12.3
  it('rejects with E_CANCELLED when the user dismisses the picker', async () => {
    vi.stubGlobal('showDirectoryPicker', () =>
      Promise.reject(new DOMException('dismissed', 'AbortError')),
    );

    const error = await rejection(pickExportDirectory());

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
  });

  // prd 3.12.4: permission failure
  it.each(['NotAllowedError', 'SecurityError'])(
    'maps %s of the picker to E_EXPORT_FAILED permission',
    async (name) => {
      vi.stubGlobal('showDirectoryPicker', () => Promise.reject(new DOMException('no', name)));

      const error = await rejection(pickExportDirectory());

      expect(error).toMatchObject({ code: 'E_EXPORT_FAILED', details: { reason: 'permission' } });
    },
  );

  it('asks for a read-write directory when the picker exists', async () => {
    const handle = await testDir('picked');
    const picker = vi.fn(() => Promise.resolve(handle));
    vi.stubGlobal('showDirectoryPicker', picker);

    await expect(pickExportDirectory()).resolves.toBe(handle);
    expect(picker).toHaveBeenCalledWith(expect.objectContaining({ mode: 'readwrite' }));
  });
});

describe('exportTripToDirectory', () => {
  /**
   * Builds a "trip source folder" in OPFS: photos, a video, a nested folder and a pre-existing
   * `Trip_X` folder; sources are the File objects read from it (like a picked folder).
   */
  async function sourceFolder(): Promise<{
    dir: FileSystemDirectoryHandle;
    sources: Map<string, ExportSource>;
  }> {
    const dir = await testDir('source');
    const jpeg = await makeJpeg(30, 40);
    const sub = await dir.getDirectoryHandle('DCIM', { create: true });
    const existing = await dir.getDirectoryHandle('Trip_X', { create: true });
    await putFile(existing, 'notes.txt', 'user file inside an old export');
    const photo = async (
      handle: FileSystemDirectoryHandle,
      name: string,
    ): Promise<ExportSource> => ({
      file: await putFile(handle, name, jpeg),
      kind: 'photo',
      widthPx: 30,
      heightPx: 40,
    });
    const sources = new Map<string, ExportSource>([
      ['p1', await photo(dir, 'IMG_1.jpg')],
      ['p2', await photo(dir, 'IMG_2.jpg')],
      ['p3', await photo(sub, 'IMG_1.jpg')], // same name, other folder → collision
      ['p4', await photo(dir, 'IMG_4.jpg')],
      ['x1', await photo(dir, 'blurry.jpg')],
      [
        'v1',
        {
          file: await putFile(dir, 'clip.mp4', new Uint8Array(200_000).fill(7)),
          kind: 'video',
          widthPx: 1920,
          heightPx: 1080,
        },
      ],
    ]);
    return { dir, sources };
  }

  const plan = makePlan(
    [
      {
        id: 'c1',
        title: 'Рим',
        photos: ['p1', 'p2', 'p3'],
        videos: ['v1'],
        slides: ['p2', 'p1', 'p3'],
      },
      { id: 'c2', title: 'Пляж...', photos: ['p4'] },
    ],
    { excluded: ['x1'] },
  );

  // prd 3.12.5–3.12.6: exporting into the trip's own source folder
  it('writes only into a new suffixed trip folder and changes no pre-existing file', async () => {
    const { dir, sources } = await sourceFolder();
    const before = await snapshot(dir);

    const result = await exportTripToDirectory({
      plan,
      sources,
      tripName: 'Trip_X',
      directory: dir,
      originals: { includeVideos: true },
      renderer: mockRenderer(),
      decodeSource: mockDecoder().decode,
    });

    const after = await snapshot(dir);
    const prefix = `${result.folderName}/`;
    expect(result.folderName).toBe('Trip_X (2)');
    expect(
      new Map([...after].filter(([p]) => p !== result.folderName && !p.startsWith(prefix))),
    ).toEqual(before);
    expect(
      [...after.keys()].filter((p) => p.startsWith(prefix) && after.get(p) !== 'dir').sort(),
    ).toEqual(
      [
        'carousels/01_Рим/01.jpg',
        'carousels/01_Рим/02.jpg',
        'carousels/01_Рим/03.jpg',
        'originals/01_Рим/IMG_1.jpg',
        'originals/01_Рим/IMG_2.jpg',
        'originals/01_Рим/IMG_1 (2).jpg',
        'originals/01_Рим/clip.mp4',
        'originals/02_Пляж/IMG_4.jpg',
      ]
        .map((p) => prefix + p)
        .sort(),
    );
  });

  // prd 3.12.2: unchanged original bytes, excluded items not copied
  it('copies originals byte-identical and never copies excluded items', async () => {
    const { dir, sources } = await sourceFolder();

    const result = await exportTripToDirectory({
      plan,
      sources,
      tripName: 'Trip_New',
      directory: dir,
      originals: { includeVideos: true },
      renderer: mockRenderer(),
      decodeSource: mockDecoder().decode,
    });

    const after = await snapshot(dir);
    const clip = sources.get('v1')?.file as File;
    expect(after.get(`${result.folderName}/originals/01_Рим/clip.mp4`)).toBe(
      `${clip.size}:${await sha256(clip)}`,
    );
    expect([...after.keys()].filter((p) => p.includes('blurry'))).toEqual(['blurry.jpg']);
  });

  // prd 2.4: videos toggle
  it('skips videos and originals when the toggles are off', async () => {
    const { dir, sources } = await sourceFolder();

    const noVideos = await exportTripToDirectory({
      plan,
      sources,
      tripName: 'A',
      directory: dir,
      originals: { includeVideos: false },
      renderer: mockRenderer(),
      decodeSource: mockDecoder().decode,
    });
    const carouselsOnly = await exportTripToDirectory({
      plan,
      sources,
      tripName: 'B',
      directory: dir,
      renderer: mockRenderer(),
      decodeSource: mockDecoder().decode,
    });

    const after = await snapshot(dir);
    expect(after.has(`${noVideos.folderName}/originals/01_Рим/clip.mp4`)).toBe(false);
    expect(after.has(`${noVideos.folderName}/originals/01_Рим/IMG_1.jpg`)).toBe(true);
    expect(after.has(`${carouselsOnly.folderName}/originals`)).toBe(false);
    expect(carouselsOnly.fileCount).toBe(3);
  });

  // prd 3.12.3: progress, cancel → E_CANCELLED, partial files stay
  it('rejects with E_CANCELLED and keeps already written files when cancelled', async () => {
    const { dir, sources } = await sourceFolder();
    const controller = new AbortController();
    const progress: ExportProgress[] = [];

    const error = await rejection(
      exportTripToDirectory({
        plan,
        sources,
        tripName: 'C',
        directory: dir,
        originals: { includeVideos: true },
        renderer: mockRenderer(),
        decodeSource: mockDecoder().decode,
        signal: controller.signal,
        onProgress: (p) => {
          progress.push(p);
          if (p.done === 4) controller.abort();
        },
      }),
    );

    const after = await snapshot(dir);
    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
    expect(isAppError(error) && error.details?.folderName).toBe('C'); // prd 3.12.3: tell where
    expect(progress.at(-1)).toEqual({ done: 4, total: 8 });
    expect(after.get('C/carousels/01_Рим/01.jpg')).toMatch(/^\d+:/);
    expect(after.has('C/originals/02_Пляж/IMG_4.jpg')).toBe(false);
  });

  // prd 3.12.3–3.12.4: the user is told which folder holds the partial files
  it('adds the trip folder name to E_EXPORT_FAILED when a write fails after creating it', async () => {
    const parent = new FakeDirectory('root', { write: 'QuotaExceededError' });
    parent.children.set('T', new FakeDirectory('T'));

    const error = await rejection(
      exportTripToDirectory({
        plan,
        sources: new Map([
          ['p1', fakePhoto('IMG_1.jpg')],
          ['p2', fakePhoto('IMG_2.jpg')],
          ['p3', fakePhoto('IMG_3.jpg')],
          ['p4', fakePhoto('IMG_4.jpg')],
          ['v1', fakePhoto('clip.mp4')],
        ]),
        tripName: 'T',
        directory: parent.asHandle(),
        renderer: mockRenderer(),
        decodeSource: mockDecoder().decode,
      }),
    );

    expect(isAppError(error) && error.code).toBe('E_EXPORT_FAILED');
    expect(isAppError(error) && error.details).toMatchObject({
      reason: 'quota',
      folderName: 'T (2)',
    });
  });

  it('carries no folder name when the export fails before the folder exists', async () => {
    const parent = new FakeDirectory('root', { createDir: 'NotAllowedError' });

    const error = await rejection(
      exportTripToDirectory({
        plan,
        sources: new Map(),
        tripName: 'T',
        directory: parent.asHandle(),
        renderer: mockRenderer(),
        decodeSource: mockDecoder().decode,
      }),
    );

    expect(isAppError(error) && error.details?.reason).toBe('permission');
    expect(isAppError(error) && error.details?.folderName).toBeUndefined();
  });

  // prd 3.12.3: no folder exists yet, so there is no partial output to point at
  it('carries no folder name when cancelled before the trip folder exists', async () => {
    const controller = new AbortController();
    controller.abort();

    const error = await rejection(
      exportTripToDirectory({
        plan,
        sources: new Map(),
        tripName: 'T',
        directory: new FakeDirectory('root').asHandle(),
        renderer: mockRenderer(),
        decodeSource: mockDecoder().decode,
        signal: controller.signal,
      }),
    );

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
    expect(isAppError(error) && error.details?.folderName).toBeUndefined();
  });
});
