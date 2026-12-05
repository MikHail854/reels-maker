/// <reference types="node" />
import { readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { LUT_FILE_NAMES } from '../src/luts';

const LUT_DIR = new URL('../luts/', import.meta.url);
const LUT_SIZE = 33; // prd 3.8.7
const MID_GREY_MAX_SHIFT = 0.1; // sanity bound of tools/make-luts/make_luts.py, not a PRD number
const ROW = /^(\d+\.\d{6}) (\d+\.\d{6}) (\d+\.\d{6})$/;
const HEADER_KEYWORD = /^(TITLE|LUT_3D_SIZE|LUT_1D_SIZE|DOMAIN_MIN|DOMAIN_MAX)\b/;

type Rgb = readonly [number, number, number];

type ParsedCube = {
  readonly title: string | null;
  readonly size: number | null;
  readonly domainMin: string | null;
  readonly domainMax: string | null;
  readonly comments: readonly string[];
  readonly rows: readonly Rgb[];
  readonly badLines: readonly string[];
  /** True when a header keyword line appears after the first data row. */
  readonly headerAfterData: boolean;
};

/** Minimal strict `.cube` reader for format validation (render-web has the real parser). */
function parseCube(text: string): ParsedCube {
  let title: string | null = null;
  let size: number | null = null;
  let domainMin: string | null = null;
  let domainMax: string | null = null;
  let headerAfterData = false;
  const comments: string[] = [];
  const rows: Rgb[] = [];
  const badLines: string[] = [];
  for (const line of text.split('\n')) {
    const row = ROW.exec(line);
    if (row) {
      rows.push([Number(row[1]), Number(row[2]), Number(row[3])]);
      continue;
    }
    if (HEADER_KEYWORD.test(line) && rows.length > 0) headerAfterData = true;
    if (line.startsWith('TITLE "')) title = line;
    else if (line.startsWith('LUT_3D_SIZE ')) size = Number(line.slice('LUT_3D_SIZE '.length));
    else if (line.startsWith('DOMAIN_MIN ')) domainMin = line;
    else if (line.startsWith('DOMAIN_MAX ')) domainMax = line;
    else if (line.startsWith('#')) comments.push(line);
    else if (line !== '') badLines.push(line);
  }
  return { title, size, domainMin, domainMax, comments, rows, badLines, headerAfterData };
}

function readCube(name: string): ParsedCube {
  return parseCube(readFileSync(new URL(name, LUT_DIR), 'utf8'));
}

/** Rows of the neutral axis (r = g = b), red index fastest. */
function greyAxis(rows: readonly Rgb[]): Rgb[] {
  const n = LUT_SIZE;
  return Array.from({ length: n }, (_, i) => rows[i + i * n + i * n * n] ?? [NaN, NaN, NaN]);
}

/** Channel `ch` minus the larger of the two other channels. */
function dominance(rgb: Rgb | undefined, ch: number): number {
  if (!rgb) return NaN;
  const others = rgb.filter((_, i) => i !== ch);
  return (rgb[ch] ?? NaN) - Math.max(...others);
}

describe('look LUT files', () => {
  // prd 3.8.7
  it('ships exactly the listed .cube files', () => {
    const files = readdirSync(LUT_DIR).filter((f) => f.endsWith('.cube'));

    expect(files.sort()).toEqual([...LUT_FILE_NAMES].sort());
  });

  // reels-conventions §6: own-work / CC0 assets only, licence recorded
  it.each(LUT_FILE_NAMES)('records a CC0 own-work licence when shipping %s', (name) => {
    const licences = readFileSync(new URL('LICENSES.md', LUT_DIR), 'utf8');
    const { comments } = readCube(name);

    const row = licences.split('\n').find((line) => line.includes(`\`${name}\``));

    expect(row).toMatch(/Own work.*\|\s*CC0-1\.0\s*\|/);
    expect(comments.some((c) => /own work/i.test(c) && c.includes('CC0-1.0'))).toBe(true);
  });

  // prd 3.8.7
  it.each(LUT_FILE_NAMES)('has a valid 33³ .cube header when reading %s', (name) => {
    const cube = readCube(name);

    expect(cube.title).toMatch(/^TITLE ".+"$/);
    expect(cube.size).toBe(LUT_SIZE);
    expect(cube.domainMin).toBe('DOMAIN_MIN 0.0 0.0 0.0');
    expect(cube.domainMax).toBe('DOMAIN_MAX 1.0 1.0 1.0');
    expect(cube.headerAfterData).toBe(false);
    expect(cube.badLines).toEqual([]);
  });

  // prd 3.8.7
  it.each(LUT_FILE_NAMES)('has 33³ rows with values in [0, 1] when reading %s', (name) => {
    const { rows } = readCube(name);

    expect(rows).toHaveLength(LUT_SIZE ** 3);
    expect(rows.flat().filter((v) => v < 0 || v > 1)).toEqual([]);
  });

  // .cube format: red index changes fastest, then green, then blue
  it.each(LUT_FILE_NAMES)('stores red fastest when reading %s', (name) => {
    const { rows } = readCube(name);
    const n = LUT_SIZE;
    const max = n - 1;

    const red = rows[max];
    const green = rows[max * n];
    const blue = rows[max * n * n];

    expect(dominance(red, 0)).toBeGreaterThan(0.5);
    expect(dominance(green, 1)).toBeGreaterThan(0.5);
    expect(dominance(blue, 2)).toBeGreaterThan(0.5);
  });

  // Generator invariant of tools/make-luts/make_luts.py (check_invariants), not a PRD rule.
  it.each(LUT_FILE_NAMES)('is non-decreasing per channel on the grey axis in %s', (name) => {
    const grey = greyAxis(readCube(name).rows);

    for (let i = 1; i < grey.length; i++) {
      for (let ch = 0; ch < 3; ch++) {
        expect(grey[i]?.[ch]).toBeGreaterThanOrEqual(grey[i - 1]?.[ch] ?? NaN);
      }
    }
  });

  // Generator invariant of tools/make-luts/make_luts.py (MID_GREY_MAX_SHIFT), not a PRD rule.
  it.each(LUT_FILE_NAMES)('keeps neutral mid-grey near 0.5 in %s', (name) => {
    const mid = greyAxis(readCube(name).rows)[(LUT_SIZE - 1) / 2] ?? [NaN, NaN, NaN];

    for (const v of mid) {
      expect(Math.abs(v - 0.5)).toBeLessThan(MID_GREY_MAX_SHIFT);
    }
  });

  // Sanity check that each look actually grades (make_luts.py GRADES), not a PRD rule.
  it.each(LUT_FILE_NAMES)('changes colours (is not identity) in %s', (name) => {
    const { rows } = readCube(name);
    const n = LUT_SIZE;

    const maxDelta = rows.reduce((acc, row, idx) => {
      const input = [idx % n, Math.floor(idx / n) % n, Math.floor(idx / (n * n))];
      const delta = Math.max(...row.map((v, ch) => Math.abs(v - (input[ch] ?? 0) / (n - 1))));
      return Math.max(acc, delta);
    }, 0);

    expect(maxDelta).toBeGreaterThan(0.02);
  });
});
