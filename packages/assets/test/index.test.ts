import { describe, expect, it } from 'vitest';

import { PACKAGE_NAME } from '../src/index';

describe('assets entry point', () => {
  it('exposes the package name when imported', () => {
    expect(PACKAGE_NAME).toBe('@trip-pack/assets');
  });
});
