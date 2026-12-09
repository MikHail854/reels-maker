import { describe, expect, it } from 'vitest';

import {
  applyTheme,
  effectiveTheme,
  initTheme,
  readStoredTheme,
  THEME_STORAGE_KEY,
  type ThemeEnv,
  toggleTheme,
} from './theme';

function fakeRoot(): ThemeEnv['root'] & { readonly attrs: Map<string, string> } {
  const attrs = new Map<string, string>();
  return {
    attrs,
    setAttribute: (name: string, value: string) => {
      attrs.set(name, value);
    },
    removeAttribute: (name: string) => {
      attrs.delete(name);
    },
    getAttribute: (name: string) => attrs.get(name) ?? null,
  };
}

function memoryStorage(initial?: string): NonNullable<ThemeEnv['storage']> & {
  readonly data: Map<string, string>;
} {
  const data = new Map<string, string>();
  if (initial !== undefined) data.set(THEME_STORAGE_KEY, initial);
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

const throwingStorage: NonNullable<ThemeEnv['storage']> = {
  getItem: () => {
    throw new DOMException('denied', 'SecurityError');
  },
  setItem: () => {
    throw new DOMException('full', 'QuotaExceededError');
  },
};

function env(storage: ThemeEnv['storage'], prefersDark = false) {
  const root = fakeRoot();
  return { storage, root, prefersDark: () => prefersDark };
}

describe('readStoredTheme', () => {
  it('returns the stored theme when it is light or dark', () => {
    // prd 3.22.2
    expect(readStoredTheme(memoryStorage('dark'))).toBe('dark');
  });

  it('returns null when the stored value is unknown', () => {
    expect(readStoredTheme(memoryStorage('sepia'))).toBeNull();
  });

  it('returns null when nothing is stored', () => {
    expect(readStoredTheme(memoryStorage())).toBeNull();
  });

  it('returns null when localStorage throws', () => {
    // prd 3.22.2: private mode handled gracefully
    expect(readStoredTheme(throwingStorage)).toBeNull();
  });

  it('returns null when storage is unavailable', () => {
    expect(readStoredTheme(null)).toBeNull();
  });
});

describe('applyTheme', () => {
  it('sets data-theme when a theme is given', () => {
    const root = fakeRoot();

    applyTheme('light', root);

    expect(root.attrs.get('data-theme')).toBe('light');
  });

  it('removes data-theme when the theme is null', () => {
    const root = fakeRoot();
    root.setAttribute('data-theme', 'dark');

    applyTheme(null, root);

    expect(root.attrs.has('data-theme')).toBe(false);
  });
});

describe('initTheme', () => {
  it('applies the stored theme when one was chosen before', () => {
    // prd 3.22.2
    const e = env(memoryStorage('dark'));

    initTheme(e);

    expect(e.root.attrs.get('data-theme')).toBe('dark');
  });

  it('leaves the media-query default when nothing is stored', () => {
    const e = env(memoryStorage());

    initTheme(e);

    expect(e.root.attrs.has('data-theme')).toBe(false);
  });
});

describe('effectiveTheme', () => {
  it('follows the OS preference when no theme is forced', () => {
    expect(effectiveTheme(env(memoryStorage(), true))).toBe('dark');
  });

  it('returns the forced theme when data-theme is set', () => {
    const e = env(memoryStorage(), true);
    e.root.setAttribute('data-theme', 'light');

    expect(effectiveTheme(e)).toBe('light');
  });
});

describe('toggleTheme', () => {
  it('switches to dark, writes data-theme and stores the choice when the OS default is light', () => {
    // prd 3.22.2
    const storage = memoryStorage();
    const e = env(storage, false);

    const next = toggleTheme(e);

    expect(next).toBe('dark');
    expect(e.root.attrs.get('data-theme')).toBe('dark');
    expect(storage.data.get('tripPack.theme')).toBe('dark');
  });

  it('switches back to light when dark is forced', () => {
    const storage = memoryStorage('dark');
    const e = env(storage, false);
    initTheme(e);

    const next = toggleTheme(e);

    expect(next).toBe('light');
    expect(storage.data.get(THEME_STORAGE_KEY)).toBe('light');
  });

  it('still applies the theme when localStorage throws on write', () => {
    // prd 3.22.2: private mode handled gracefully
    const e = env(throwingStorage, true);

    const next = toggleTheme(e);

    expect(next).toBe('light');
    expect(e.root.attrs.get('data-theme')).toBe('light');
  });

  it('still applies the theme when storage is unavailable', () => {
    const e = env(null, false);

    expect(toggleTheme(e)).toBe('dark');
    expect(e.root.attrs.get('data-theme')).toBe('dark');
  });
});
