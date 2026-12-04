import { describe, expect, it } from 'vitest';

import { ru, t } from './ru';

describe('t', () => {
  it('returns the dictionary string when the key exists', () => {
    const key = 'app.title';

    const text = t(key);

    expect(text).toBe(ru[key]);
  });
});

describe('ru', () => {
  it('has a non-empty string for every key when the dictionary is loaded', () => {
    const entries = Object.entries(ru);

    const empty = entries.filter(([, value]) => value.trim() === '');

    expect(empty).toEqual([]);
  });
});
