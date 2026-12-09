import type { ReactNode } from 'react';

import { t } from '../app/i18n/ru';
import { type Theme, useTheme } from '../app/theme';
import { MoonIcon, SunIcon } from './ui/icons';
import { FOCUS_RING } from './ui/styles';

export type ThemeToggleProps = {
  readonly theme: Theme;
  readonly onToggle: () => void;
};

/**
 * prd 3.22.2: in dark the toggle shows the sun with «Светлая тема», in light the moon with
 * «Тёмная тема». The label is visible from `sm`, screen-reader-only on phones.
 */
export function ThemeToggle({ theme, onToggle }: ThemeToggleProps) {
  const dark = theme === 'dark';
  const label = t(dark ? 'theme.toLight' : 'theme.toDark');
  return (
    <button
      type="button"
      onClick={onToggle}
      title={label}
      className={`inline-flex h-11 min-w-11 items-center justify-center gap-2 rounded-btn px-3 text-sm font-medium text-nav-fg transition-colors hover:bg-sel sm:h-10 ${FOCUS_RING}`}
      data-testid="theme-toggle"
      data-theme-current={theme}
    >
      {dark ? <SunIcon /> : <MoonIcon />}
      <span className="max-sm:sr-only">{label}</span>
    </button>
  );
}

export type AppHeaderProps = {
  /** Screen actions, placed before the theme toggle. */
  readonly actions?: ReactNode;
};

/**
 * App header (prd 3.22.1): 56 px on phones / 64 px from `sm`, bottom border `line`; product name
 * on the left, actions and the theme toggle on the right.
 */
export function AppHeader({ actions }: AppHeaderProps) {
  const [theme, toggle] = useTheme();
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-page">
      <div className="mx-auto flex h-14 w-full max-w-3xl items-center justify-between gap-2 px-4 sm:h-16">
        <p className="text-base font-semibold tracking-[-0.01em]">{t('app.title')}</p>
        <div className="flex items-center gap-1">
          {actions}
          <ThemeToggle theme={theme} onToggle={toggle} />
        </div>
      </div>
    </header>
  );
}
