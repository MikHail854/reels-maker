import type { PickedFile } from '@trip-pack/media-web';
import { describe, expect, it } from 'vitest';

import { addToSources, countMediaFiles, filesOfSources, removeSource } from './pickSources';

function file(relativePath: string, content = 'x'): PickedFile {
  const name = relativePath.slice(relativePath.lastIndexOf('/') + 1);
  return { file: new File([content], name, { lastModified: 1000 }), relativePath };
}

const shape = (sources: ReturnType<typeof addToSources>) =>
  sources.map((s) => [s.folder, s.files.map((f) => f.relativePath)]);

// prd 3.27.1–3.27.3
describe('addToSources', () => {
  it('makes a source per root folder and one for separate files when a drop mixes them', () => {
    const sources = addToSources([], [file('A/1.jpg'), file('x.jpg'), file('B/s/2.jpg')]);

    expect(shape(sources)).toEqual([
      ['A', ['A/1.jpg']],
      [null, ['x.jpg']],
      ['B', ['B/s/2.jpg']],
    ]);
    expect(new Set(sources.map((s) => s.id)).size).toBe(3);
  });

  it('collects separately picked files in one source when picked in several steps', () => {
    const sources = addToSources(addToSources([], [file('x.jpg')]), [file('y.jpg')]);

    expect(shape(sources)).toEqual([[null, ['x.jpg', 'y.jpg']]]);
  });

  it('extends the source when the same folder is picked again with new files', () => {
    const first = addToSources([], [file('A/1.jpg')]);

    const sources = addToSources(first, [file('A/2.jpg'), file('A/1.jpg')]);

    expect(shape(sources)).toEqual([['A', ['A/1.jpg', 'A/2.jpg']]]);
  });

  it('keeps folders apart when they share a name but no file', () => {
    const first = addToSources([], [file('DCIM/1.jpg', 'phone')]);

    const sources = addToSources(first, [file('DCIM/1.jpg', 'camera!')]);

    expect(shape(sources)).toEqual([
      ['DCIM', ['DCIM/1.jpg']],
      ['DCIM', ['DCIM/1.jpg']],
    ]);
  });

  it('returns the same list when every file is already selected', () => {
    const first = addToSources([], [file('A/1.jpg')]);

    expect(addToSources(first, [file('A/1.jpg')])).toBe(first);
  });

  it('counts a file once when one pick lists it twice', () => {
    expect(filesOfSources(addToSources([], [file('A/1.jpg'), file('A/1.jpg')]))).toHaveLength(1);
  });
});

describe('removeSource', () => {
  it('drops only the files of that source', () => {
    const sources = addToSources([], [file('A/1.jpg'), file('B/2.jpg')]);

    expect(shape(removeSource(sources, sources[0]?.id ?? -1))).toEqual([['B', ['B/2.jpg']]]);
  });
});

describe('countMediaFiles', () => {
  // prd 3.27.5, 3.1.2
  it('ignores other types and system files', () => {
    const files = [file('A/1.heic'), file('A/2.MOV'), file('A/n.txt'), file('A/.thumbnails/3.jpg')];

    expect(countMediaFiles(files, true)).toBe(2);
  });

  it('ignores videos when video is off', () => {
    // prd 3.1.2: photo-only release (FEATURES.video off)
    const files = [file('A/1.heic'), file('A/2.MOV'), file('A/3.mp4')];

    expect(countMediaFiles(files, false)).toBe(1);
  });
});
