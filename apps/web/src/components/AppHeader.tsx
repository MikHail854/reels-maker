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
  /** Replaces the product name on the left (e.g. «← К поездке», prd 3.22.9). */
  readonly leading?: ReactNode;
  /** Makes the product name a button (way to the start page); plain text without it. */
  readonly onHome?: (() => void) | undefined;
};

/** Product name of the header; a button when `onHome` is given. */
export function ProductName({ onHome }: { onHome: (() => void) | undefined }) {
  const text = 'text-base font-semibold tracking-[-0.01em]';
  if (onHome === undefined) return <p className={text}>{t('app.title')}</p>;
  return (
    <button
      type="button"
      onClick={onHome}
      className={`inline-flex h-11 cursor-pointer items-center hover:opacity-70 sm:h-10 ${text} ${FOCUS_RING}`}
      data-testid="nav-home"
    >
      {t('app.title')}
    </button>
  );
}

/**
 * App header (prd 3.22.1): 56 px on phones / 64 px from `sm`, bottom border `line`; product name
 * (or the screen's `leading` element) on the left, actions and the theme toggle on the right. The
 * row is full width with 28 px side padding from 1024 px on every screen, so nothing jumps.
 */
export function AppHeader({ actions, leading, onHome }: AppHeaderProps) {
  const [theme, toggle] = useTheme();
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-page">
      <div className="mx-auto flex h-14 w-full items-center justify-between gap-2 px-4 sm:h-16 lg:px-7">
        {leading ?? <ProductName onHome={onHome} />}
        <div className="flex items-center gap-1">
          {actions}
          <ThemeToggle theme={theme} onToggle={toggle} />
        </div>
      </div>
    </header>
  );
}
