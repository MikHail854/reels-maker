import { describe, expect, it } from 'vitest';

import { PACKAGE_NAME } from '../src/index';

describe('export-web entry point', () => {
  it('exposes the package name when imported', () => {
    expect(PACKAGE_NAME).toBe('@trip-pack/export-web');
  });
});
