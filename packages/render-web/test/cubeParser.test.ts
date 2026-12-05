import { AppError, LUT_SIZE } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import { parseCube } from '../src/gl/cubeParser';
import { identityCube, readLutText } from './helpers';

function expectCubeError(text: string, reason: RegExp, expectedSize = 2): void {
  let caught: unknown;
  try {
    parseCube(text, expectedSize);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(AppError);
  expect((caught as AppError).code).toBe('E_INTERNAL');
  expect(String((caught as AppError).details?.reason)).toMatch(reason);
}

const TWO_ROWS = ['0 0 0', '1 0 0', '0 1 0', '1 1 0', '0 0 1', '1 0 1', '0 1 1', '1 1 1'];

describe('parseCube', () => {
  it('parses a shipped look LUT with LUT_3D_SIZE equal to core LUT_SIZE when given the real file', async () => {
    // prd 3.8.7: 33³ LUT
    const text = await readLutText('warm');

    const lut = parseCube(text);

    expect(lut.size).toBe(LUT_SIZE);
    expect(lut.data.length).toBe(LUT_SIZE ** 3 * 3);
    expect(lut.data[0]).toBeCloseTo(0.03419, 5); // first row "0.034190 0.025000 0.015682"
    expect(lut.data[3]).toBeCloseTo(0.070479, 5); // second row: red index changes fastest
  });

  it('keeps rows in file order (red fastest) when parsing an identity LUT', () => {
    const lut = parseCube(identityCube(3), 3);

    // row index = r + 3g + 9b; row 1 is (r=0.5, g=0, b=0), row 3 is (0, 0.5, 0), row 9 is (0, 0, 0.5)
    expect(Array.from(lut.data.slice(3, 6))).toEqual([0.5, 0, 0]);
    expect(Array.from(lut.data.slice(9, 12))).toEqual([0, 0.5, 0]);
    expect(Array.from(lut.data.slice(27, 30))).toEqual([0, 0, 0.5]);
  });

  it('accepts comments, blank lines, CRLF, TITLE and a 0..1 domain when present', () => {
    const text = [
      '# comment',
      'TITLE "x"',
      '',
      'LUT_3D_SIZE 2',
      'DOMAIN_MIN 0 0 0',
      'DOMAIN_MAX 1 1 1',
      ...TWO_ROWS,
      '',
    ].join('\r\n');

    const lut = parseCube(text, 2);

    expect(lut.size).toBe(2);
    expect(lut.data.length).toBe(24);
  });

  it('rejects the file when LUT_3D_SIZE differs from core LUT_SIZE', () => {
    expectCubeError(identityCube(2), /LUT_3D_SIZE 2 != expected 33/, LUT_SIZE);
  });

  it('rejects the file when LUT_3D_SIZE is missing', () => {
    expectCubeError('TITLE "x"', /missing LUT_3D_SIZE/);
  });

  it('rejects the file when data rows come before LUT_3D_SIZE', () => {
    expectCubeError(['0 0 0', 'LUT_3D_SIZE 2'].join('\n'), /data before LUT_3D_SIZE/);
  });

  it('rejects the file when the row count is not size³', () => {
    expectCubeError(['LUT_3D_SIZE 2', ...TWO_ROWS.slice(1)].join('\n'), /expected 8 rows, got 7/);
  });

  it('rejects the file when a row does not have three numbers', () => {
    expectCubeError(
      ['LUT_3D_SIZE 2', '0 0', ...TWO_ROWS.slice(1)].join('\n'),
      /expected 3 numbers/,
    );
  });

  it('rejects the file when a value is not a number', () => {
    expectCubeError(['LUT_3D_SIZE 2', '0 0 1e', ...TWO_ROWS.slice(1)].join('\n'), /not a number/);
  });

  it('rejects the file when the domain is not 0..1', () => {
    expectCubeError(
      ['LUT_3D_SIZE 2', 'DOMAIN_MAX 2 2 2', ...TWO_ROWS].join('\n'),
      /unsupported domain/,
    );
  });

  it('rejects the file when it is a 1D LUT', () => {
    expectCubeError(
      ['LUT_1D_SIZE 2', '0 0 0', '1 1 1'].join('\n'),
      /unsupported keyword LUT_1D_SIZE/,
    );
  });

  it('rejects the file when LUT_3D_SIZE is not an integer ≥ 2', () => {
    expectCubeError('LUT_3D_SIZE 1.5', /bad LUT_3D_SIZE/);
  });
});
