import { parseTripPlan } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import {
  chapterFolderName,
  defaultTripName,
  nameKey,
  numberWidth,
  sanitizeFileName,
  sanitizeName,
  sanitizeTripName,
  slideFileName,
  summaryFolderName,
  uniqueName,
  withSuffix,
} from '../src/naming';
import { makePlan } from './helpers';

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

// prd 2.4: chapter titles become folder names on Windows/macOS/Linux file systems
describe('sanitizeName', () => {
  it('keeps Cyrillic letters and spaces when the title is already valid', () => {
    expect(sanitizeName('Рим, 12–14 мая')).toBe('Рим, 12–14 мая');
  });

  it('replaces characters forbidden on Windows when present', () => {
    expect(sanitizeName('a<b>c:d"e/f\\g|h?i*j')).toBe('a_b_c_d_e_f_g_h_i_j');
  });

  it('replaces control characters and collapses whitespace when present', () => {
    expect(sanitizeName('a\u0001b\t\n  c')).toBe('a_b c');
  });

  it('removes trailing dots and spaces when present (Windows)', () => {
    expect(sanitizeName('Пляж... ')).toBe('Пляж');
  });

  it('replaces leading dots when the name would be hidden', () => {
    expect(sanitizeName('.config')).toBe('_config');
  });

  // prd 3.12.6: a title can never point outside the trip folder
  it('produces no path separator and no leading dot when the title is a relative path', () => {
    const name = sanitizeName('../../etc');

    expect(name).not.toMatch(/[/\\]/);
    expect(name.startsWith('.')).toBe(false);
  });

  it('returns an underscore when the title is a parent-folder reference', () => {
    expect(sanitizeName('..')).toBe('_');
  });

  it('prefixes a Windows reserved device name when the title is one', () => {
    expect(sanitizeName('CON')).toBe('_CON');
  });

  it('prefixes a reserved name when it has an extension', () => {
    expect(sanitizeName('lpt1.txt')).toBe('_lpt1.txt');
  });

  it('prefixes a reserved name when only a trailing dot follows it', () => {
    expect(sanitizeName('CON.')).toBe('_CON');
  });

  it('prefixes a reserved name when it uses a superscript digit', () => {
    expect(sanitizeName('COM¹')).toBe('_COM¹');
  });

  it('keeps a name that only starts like a reserved one', () => {
    expect(sanitizeName('Console')).toBe('Console');
  });

  it('returns an underscore when only dots are left', () => {
    expect(sanitizeName('...')).toBe('_');
  });

  it('returns an underscore when only spaces are left', () => {
    expect(sanitizeName('   ')).toBe('_');
  });

  it('caps the length in code points without splitting surrogate pairs', () => {
    const name = sanitizeName('😀'.repeat(10), 5);

    expect(name).toBe('😀'.repeat(5));
  });

  it('strips a trailing space when the truncation lands on it', () => {
    expect(sanitizeName('abc def', 4)).toBe('abc');
  });

  it('strips a trailing dot when the truncation lands on it', () => {
    expect(sanitizeName('ab.cd', 3)).toBe('ab');
  });

  it('normalizes to NFC when the input is decomposed', () => {
    const decomposed = 'Йошкар-Ола'.normalize('NFD');

    expect(sanitizeName(decomposed)).toBe('Йошкар-Ола'.normalize('NFC'));
  });
});

// Worst-case relative path stays well below the Windows 260-char limit (constants.ts).
describe('default length caps', () => {
  it('caps chapter titles at 40 code points by default', () => {
    expect(Array.from(sanitizeName('я'.repeat(100)))).toHaveLength(40);
  });

  it('caps trip names at 60 code points', () => {
    expect(Array.from(sanitizeTripName('t'.repeat(100)))).toHaveLength(60);
  });

  it('caps file names at 100 code points and keeps the extension', () => {
    const file = sanitizeFileName(`${'f'.repeat(200)}.jpeg`);

    expect(Array.from(file)).toHaveLength(100);
    expect(file.endsWith('.jpeg')).toBe(true);
  });

  it('keeps the worst-case originals path under 230 characters', () => {
    const trip = `${sanitizeTripName('t'.repeat(100))} (9999)`;
    const folder = chapterFolderName(999, 'ж'.repeat(100), numberWidth(999));
    const file = withSuffix(sanitizeFileName(`${'f'.repeat(200)}.jpeg`), 99, 'file');

    expect([trip, 'originals', folder, file].join('/').length).toBeLessThan(260 - 30);
  });
});

// prd 2.4: original file names in originals/NN_<title>/<fileName>
describe('sanitizeFileName', () => {
  it('keeps the extension when the base is truncated', () => {
    const name = sanitizeFileName(`${'x'.repeat(200)}.HEIC`, 20);

    expect(name).toBe(`${'x'.repeat(15)}.HEIC`);
  });

  it('sanitizes the base name when it contains forbidden characters', () => {
    expect(sanitizeFileName('a:b.jpg')).toBe('a_b.jpg');
  });

  it('sanitizes the extension when it contains forbidden characters', () => {
    expect(sanitizeFileName('a.j:g')).toBe('a.j_g');
  });

  it('makes a dot-only name visible when the file name is just an extension', () => {
    expect(sanitizeFileName('.jpg')).toBe('_jpg');
  });

  it('does not split a surrogate pair when the cut lands inside one', () => {
    const name = sanitizeFileName('ab😀😀.jpg', 7);

    expect(name).toBe('ab😀.jpg');
    expect(name).not.toMatch(LONE_SURROGATE);
  });
});

describe('uniqueName', () => {
  // prd 2.4: name collisions get the suffix " (2)"
  it('adds " (2)" before the extension when a file name is taken', () => {
    const taken = new Set<string>();

    const names = ['IMG_1.jpg', 'IMG_1.jpg', 'IMG_1.jpg'].map((n) => uniqueName(n, taken, 'file'));

    expect(names).toEqual(['IMG_1.jpg', 'IMG_1 (2).jpg', 'IMG_1 (3).jpg']);
  });

  it('treats names differing only in case as a collision (Windows/macOS)', () => {
    const taken = new Set([nameKey('img_1.JPG')]);

    expect(uniqueName('IMG_1.jpg', taken, 'file')).toBe('IMG_1 (2).jpg');
  });

  // prd 3.12.6: existing trip folder → " (2)", " (3)"…
  it('appends the suffix to the whole folder name when a folder is taken', () => {
    const taken = new Set([nameKey('Trip_2024.05'), nameKey('Trip_2024.05 (2)')]);

    expect(uniqueName('Trip_2024.05', taken, 'folder')).toBe('Trip_2024.05 (3)');
  });

  it('keeps a file name without extension intact when suffixing', () => {
    expect(withSuffix('README', 2, 'file')).toBe('README (2)');
  });
});

describe('folder and file names', () => {
  // prd 2.4: carousels/NN_<chapter-title>/NN.jpg, 01 = cover; summary → 00_Итоги поездки
  it('numbers chapter folders with two digits when there are fewer than 100 chapters', () => {
    expect(chapterFolderName(3, 'Рим: Колизей', numberWidth(12))).toBe('03_Рим_ Колизей');
  });

  it('uses two digits when there are exactly 99 entries', () => {
    expect(numberWidth(99)).toBe(2);
  });

  it('uses three digits when there are exactly 100 entries', () => {
    expect(numberWidth(100)).toBe(3);
  });

  it('widens the number when there are 100 or more chapters', () => {
    expect(chapterFolderName(7, 'A', numberWidth(120))).toBe('007_A');
  });

  it('names the summary folder 00_Итоги поездки', () => {
    expect(summaryFolderName(2)).toBe('00_Итоги поездки');
  });

  it('names the cover 01.jpg when it is the first slide', () => {
    expect(slideFileName(0, 10)).toBe('01.jpg');
  });

  it('names the tenth slide 10.jpg when the carousel has ten slides', () => {
    expect(slideFileName(9, 10)).toBe('10.jpg');
  });
});

describe('defaultTripName', () => {
  // prd 2.4: Trip_<dateFrom>_<dateTo> (YYYY-MM-DD)
  it('uses the first chapter start and the last chapter end when chapters exist', () => {
    const plan = makePlan([
      { id: 'a', title: 'A', photos: ['p1'] },
      { id: 'b', title: 'B', photos: ['p2'] },
    ]);

    const name = defaultTripName(plan, (ms) => new Date(ms).toISOString().slice(0, 10));

    expect(name).toBe('Trip_2024-05-12_2024-05-13');
  });

  it('uses the latest chapter end when an earlier chapter ends last', () => {
    const base = makePlan([
      { id: 'a', title: 'A', photos: ['p1'] },
      { id: 'b', title: 'B', photos: ['p2'] },
    ]);
    const [first, second] = base.chapters;
    const plan = parseTripPlan({
      ...base,
      chapters: [{ ...first, dateTo: Date.UTC(2024, 4, 20, 12) }, second],
    });

    const name = defaultTripName(plan, (ms) => new Date(ms).toISOString().slice(0, 10));

    expect(name).toBe('Trip_2024-05-12_2024-05-20');
  });

  it('formats dates in the local time zone by default', () => {
    const plan = makePlan([{ id: 'a', title: 'A', photos: ['p1'] }]);

    expect(defaultTripName(plan)).toMatch(/^Trip_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}$/);
  });

  it('returns Trip when the plan has no chapters', () => {
    expect(defaultTripName(makePlan([]))).toBe('Trip');
  });

  it('sanitizes a user-edited trip name when it has forbidden characters', () => {
    expect(sanitizeTripName('Италия / 2024. ')).toBe('Италия _ 2024');
  });
});
