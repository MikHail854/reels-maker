// eslint-disable-next-line no-restricted-imports -- test-only: checks core LUT ids against the shipped asset list (T7 review)
import { LUT_FILE_NAMES } from '@trip-pack/assets';
import { LUT_IDS, LUT_SIZE } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import { parseCube } from '../src/gl/cubeParser';
import { readLutText } from './helpers';

describe('look LUT ids', () => {
  it('match the asset file names one to one when compared in order', () => {
    // prd 3.8.7: every look LUT id has a shipped .cube file and vice versa
    expect(LUT_IDS.map((id) => `${id}.cube`)).toEqual([...LUT_FILE_NAMES]);
  });

  it.each(LUT_IDS)('resolve to a parseable %s.cube of size LUT_SIZE when loaded', async (id) => {
    const lut = parseCube(await readLutText(id));

    expect(lut.size).toBe(LUT_SIZE);
  });
});
