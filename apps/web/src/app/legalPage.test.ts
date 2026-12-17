import { describe, expect, it } from 'vitest';

import { legalPageHref, legalPageOf } from './legalPage';

describe('legalPageOf', () => {
  it.each(['privacy', 'terms'] as const)('opens %s from its own address', (page) => {
    const { search } = new URL(legalPageHref(page), 'http://localhost');

    expect(legalPageOf(search)).toBe(page);
  });

  it.each(['', '?debug=1', '?page=', '?page=other'])('opens the app for "%s"', (search) => {
    expect(legalPageOf(search)).toBeNull();
  });
});
