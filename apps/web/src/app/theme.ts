/**
 * Light / dark theme (prd 3.22.2). The default follows `prefers-color-scheme` in CSS (index.css),
 * so the first paint never flashes; a click on the header toggle stores `"light" | "dark"` in
 * `localStorage["tripPack.theme"]` and sets `data-theme` on `<html>`, which overrides the media
 * query. No server, no cookie. Storage failures (private mode, blocked storage) are ignored: the
 * theme then lasts for the page only.
 */
import { useCallback, useEffect, useState } from 'react';

export type Theme = 'light' | 'dark';

/** prd 3.22.2: the only persisted UI preference of the theme. */
export const THEME_STORAGE_KEY = 'tripPack.theme';

const DARK_QUERY = '(prefers-color-scheme: dark)';

/** Browser surface the theme needs; injected in tests. */
export type ThemeEnv = {
  /** `null` when storage is unavailable (access throws). */
  readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly root: Pick<HTMLElement, 'setAttribute' | 'removeAttribute' | 'getAttribute'>;
  /** Whether the OS prefers dark. */
  readonly prefersDark: () => boolean;
};

function safeStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return window.localStorage;
  } catch {
    return null; // SecurityError: storage disabled for this origin
  }
}

/** The real browser environment. */
export function browserThemeEnv(): ThemeEnv {
  return {
    storage: safeStorage(),
    root: document.documentElement,
    prefersDark: () => window.matchMedia(DARK_QUERY).matches,
  };
}

function isTheme(value: unknown): value is Theme {
  return value === 'light' || value === 'dark';
}

/** The theme the user chose earlier, or `null` (none, unknown value, storage unavailable). */
export function readStoredTheme(storage: ThemeEnv['storage']): Theme | null {
  if (storage === null) return null;
  try {
    const value = storage.getItem(THEME_STORAGE_KEY);
    return isTheme(value) ? value : null;
  } catch {
    return null;
  }
}

/** Forces `theme` on `<html>`; `null` removes the override (back to the media query). */
export function applyTheme(theme: Theme | null, root: ThemeEnv['root']): void {
  if (theme === null) root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', theme);
}

/** The theme on screen: the forced one, else the OS preference. */
export function effectiveTheme(env: ThemeEnv): Theme {
  const forced = env.root.getAttribute('data-theme');
  if (isTheme(forced)) return forced;
  return env.prefersDark() ? 'dark' : 'light';
}

/** Applies the stored choice (call before the first React render, `main.tsx`). */
export function initTheme(env: ThemeEnv): void {
  applyTheme(readStoredTheme(env.storage), env.root);
}

/** Switches to the other theme, stores and applies it; returns the new theme. */
export function toggleTheme(env: ThemeEnv): Theme {
  const next: Theme = effectiveTheme(env) === 'dark' ? 'light' : 'dark';
  applyTheme(next, env.root);
  try {
    env.storage?.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // Quota / private mode: the theme still applies for this page.
  }
  return next;
}

/**
 * The effective theme and a toggle for the header button. Follows OS changes while the user has
 * not chosen a theme in this page.
 */
export function useTheme(): readonly [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => effectiveTheme(browserThemeEnv()));
  useEffect(() => {
    const query = window.matchMedia(DARK_QUERY);
    const onChange = (): void => {
      setTheme(effectiveTheme(browserThemeEnv()));
    };
    query.addEventListener('change', onChange);
    return () => {
      query.removeEventListener('change', onChange);
    };
  }, []);
  const toggle = useCallback(() => {
    setTheme(toggleTheme(browserThemeEnv()));
  }, []);
  return [theme, toggle] as const;
}
