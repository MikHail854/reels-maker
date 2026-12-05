import { AppError } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import { classifyFile, isSystemFile } from '../src/fileKind';
import { pickedFromDataTransfer, pickedFromEntries, pickedFromFileList } from '../src/pick';

/** Fake `FileSystemFileEntry`. */
function fileEntry(fullPath: string): FileSystemEntry {
  const name = fullPath.split('/').pop() ?? fullPath;
  return {
    isFile: true,
    isDirectory: false,
    name,
    fullPath,
    file: (ok: (f: File) => void) => ok(new File(['x'], name)),
  } as unknown as FileSystemEntry;
}

/**
 * Fake directory whose reader returns children in batches of `batchSize`; `onRead` runs before
 * each `readEntries` call with its 1-based number.
 */
function dirEntry(
  fullPath: string,
  kids: FileSystemEntry[],
  batchSize = 2,
  onRead: (call: number) => void = () => undefined,
): FileSystemEntry {
  return {
    isFile: false,
    isDirectory: true,
    name: fullPath.split('/').pop() ?? fullPath,
    fullPath,
    createReader: () => {
      let at = 0;
      let calls = 0;
      return {
        readEntries: (ok: (e: FileSystemEntry[]) => void) => {
          onRead(++calls);
          const batch = kids.slice(at, at + batchSize);
          at += batchSize;
          ok(batch);
        },
      };
    },
  } as unknown as FileSystemEntry;
}

describe('pickedFromEntries', () => {
  it('walks folders recursively when readEntries returns several batches', async () => {
    // prd 3.1.1 drag&drop of folders (recursive)
    const tree = dirEntry('/Trip', [
      fileEntry('/Trip/a.jpg'),
      fileEntry('/Trip/b.jpg'),
      fileEntry('/Trip/c.jpg'),
      dirEntry('/Trip/Day2', [fileEntry('/Trip/Day2/d.mov')]),
      fileEntry('/Trip/e.png'),
    ]);

    const { files, skippedUnreadableCount } = await pickedFromEntries([
      tree,
      fileEntry('/loose.heic'),
    ]);

    expect(skippedUnreadableCount).toBe(0);
    expect(files.map((f) => f.relativePath)).toEqual([
      'Trip/a.jpg',
      'Trip/b.jpg',
      'Trip/c.jpg',
      'Trip/Day2/d.mov',
      'Trip/e.png',
      'loose.heic',
    ]);
    expect(files[0]?.file.name).toBe('a.jpg');
  });

  it('skips and counts entries when they cannot be read', async () => {
    // prd 3.1.1: a vanished or locked entry never aborts the pick
    const broken = {
      isFile: true,
      isDirectory: false,
      name: 'gone.jpg',
      fullPath: '/gone.jpg',
      file: (_ok: unknown, fail: (e: Error) => void) => fail(new Error('NotFoundError')),
    } as unknown as FileSystemEntry;

    const brokenDir = {
      isFile: false,
      isDirectory: true,
      name: 'locked',
      fullPath: '/locked',
      createReader: () => ({
        readEntries: (_ok: unknown, fail: (e: Error) => void) => fail(new Error('SecurityError')),
      }),
    } as unknown as FileSystemEntry;

    const result = await pickedFromEntries([broken, brokenDir, fileEntry('/ok.jpg')]);

    expect(result.files.map((f) => f.relativePath)).toEqual(['ok.jpg']);
    expect(result.skippedUnreadableCount).toBe(2);
  });

  it('throws E_CANCELLED when the signal is aborted before the walk', async () => {
    // prd §4 E_CANCELLED
    const controller = new AbortController();
    controller.abort();

    const error: unknown = await pickedFromEntries([fileEntry('/a.jpg')], controller.signal).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('E_CANCELLED');
  });
});

describe('pickedFromEntries — cancellation', () => {
  it('throws E_CANCELLED when aborted during the second readEntries batch', async () => {
    // prd §4 E_CANCELLED: checked between batches of a directory walk
    const controller = new AbortController();
    const kids = ['a', 'b', 'c', 'd', 'e'].map((n) => fileEntry(`/Trip/${n}.jpg`));
    const tree = dirEntry('/Trip', kids, 2, (call) => {
      if (call === 2) controller.abort();
    });

    const error: unknown = await pickedFromEntries([tree], controller.signal).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('E_CANCELLED');
  });
});

describe('pickedFromFileList', () => {
  it('uses webkitRelativePath from a folder pick and the name otherwise', () => {
    // prd 2.2 relativePath
    const inFolder = new File(['x'], 'a.jpg');
    Object.defineProperty(inFolder, 'webkitRelativePath', { value: 'Trip/Day1/a.jpg' });
    const loose = new File(['x'], 'b.jpg');

    const files = pickedFromFileList([inFolder, loose]);

    expect(files.map((f) => f.relativePath)).toEqual(['Trip/Day1/a.jpg', 'b.jpg']);
  });
});

describe('pickedFromDataTransfer', () => {
  it('returns dropped files with their names as paths', async () => {
    // prd 3.1.1 multi-file drop
    const dt = new DataTransfer();
    dt.items.add(new File(['x'], 'a.jpg'));
    dt.items.add(new File(['y'], 'b.mp4'));

    const { files, skippedUnreadableCount } = await pickedFromDataTransfer(dt);

    expect(files.map((f) => f.relativePath).sort()).toEqual(['a.jpg', 'b.mp4']);
    expect(skippedUnreadableCount).toBe(0);
  });

  it('returns nothing for a drop without files', async () => {
    const dt = new DataTransfer();
    dt.items.add('text', 'text/plain');

    expect((await pickedFromDataTransfer(dt)).files).toEqual([]);
  });
});

describe('classifyFile', () => {
  it('accepts the PRD photo and video extensions when written in any case', () => {
    // prd 3.1.2
    expect(classifyFile('a.JPG')).toEqual({ kind: 'photo', format: 'jpeg' });
    expect(classifyFile('a.jpeg')).toEqual({ kind: 'photo', format: 'jpeg' });
    expect(classifyFile('a.heic')).toEqual({ kind: 'photo', format: 'heic' });
    expect(classifyFile('a.HEIF')).toEqual({ kind: 'photo', format: 'heic' });
    expect(classifyFile('a.png')).toEqual({ kind: 'photo', format: 'png' });
    expect(classifyFile('a.webp')).toEqual({ kind: 'photo', format: 'webp' });
    expect(classifyFile('a.mp4')).toEqual({ kind: 'video', format: 'mp4' });
    expect(classifyFile('a.MOV')).toEqual({ kind: 'video', format: 'mov' });
    expect(classifyFile('a.m4v')).toEqual({ kind: 'video', format: 'm4v' });
  });

  it('marks a file as other when its type is not accepted', () => {
    // prd 3.1.2: counted as "другого типа"
    expect(classifyFile('notes.txt')).toEqual({ kind: 'other' });
    expect(classifyFile('raw.dng')).toEqual({ kind: 'other' });
    expect(classifyFile('README')).toEqual({ kind: 'other' });
  });

  it('marks OS sidecar files as system when they have a media extension', () => {
    // prd 3.1.2: ._*, .DS_Store, Thumbs.db (+ desktop.ini) are skipped and not counted
    expect(classifyFile('._IMG_0001.JPG')).toEqual({ kind: 'system' });
    expect(classifyFile('.DS_Store')).toEqual({ kind: 'system' });
    expect(classifyFile('Thumbs.db')).toEqual({ kind: 'system' });
    expect(classifyFile('desktop.ini')).toEqual({ kind: 'system' });
    expect(isSystemFile('IMG_0001.JPG')).toBe(false);
  });

  it('marks Windows sidecars as system when their names are in another case', () => {
    // prd 3.1.2
    expect(classifyFile('THUMBS.DB')).toEqual({ kind: 'system' });
    expect(classifyFile('Desktop.ini')).toEqual({ kind: 'system' });
  });

  it('does not treat "." as a dot-folder when the path starts with ./', () => {
    // prd 3.1.2: only real dot-prefixed folder names are hidden
    expect(classifyFile('a.jpg', './a.jpg')).toEqual({ kind: 'photo', format: 'jpeg' });
    expect(classifyFile('a.jpg', '../Trip/a.jpg')).toEqual({ kind: 'photo', format: 'jpeg' });
  });

  it('marks a file as system when its name is dot-prefixed', () => {
    // prd 3.1.2: Android trash/pending files, hidden files
    expect(classifyFile('.trashed-1712345678-IMG_1.jpg')).toEqual({ kind: 'system' });
    expect(classifyFile('.pending-1712345678-VID_1.mp4')).toEqual({ kind: 'system' });
    expect(classifyFile('.jpg')).toEqual({ kind: 'system' });
  });

  it('marks a file as system when it is inside a dot-prefixed folder', () => {
    // prd 3.1.2
    expect(classifyFile('123.jpg', 'Phone/DCIM/.thumbnails/123.jpg')).toEqual({ kind: 'system' });
    expect(classifyFile('a.jpg', '.hidden\\a.jpg')).toEqual({ kind: 'system' });
    expect(classifyFile('IMG_1.jpg', 'Phone/DCIM/Camera/IMG_1.jpg')).toEqual({
      kind: 'photo',
      format: 'jpeg',
    });
    expect(classifyFile('IMG_1.jpg', 'Trip.2026/IMG_1.jpg')).toEqual({
      kind: 'photo',
      format: 'jpeg',
    });
  });
});
