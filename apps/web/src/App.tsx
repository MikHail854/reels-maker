import { type ReactNode, useEffect } from 'react';

import { t } from './app/i18n/ru';
import { type Screen, useApp } from './app/store';
import { ErrorBanner, WarningList } from './components/ErrorBanner';
import { About } from './screens/About';
import { Excluded } from './screens/Excluded';
import { Export } from './screens/Export';
import { Pick } from './screens/Pick';
import { Processing } from './screens/Processing';
import { Review } from './screens/Review';
import { Unsupported } from './screens/Unsupported';

/** Screen components by store screen (T20b/T20c replace Review / Excluded / Export / About). */
const SCREENS: Readonly<Record<Screen, () => ReactNode>> = {
  unsupported: Unsupported,
  pick: Pick,
  processing: Processing,
  review: Review,
  excluded: Excluded,
  export: Export,
  about: About,
};

function Header() {
  const screen = useApp((s) => s.screen);
  const go = useApp((s) => s.go);
  const exporting = useApp((s) => s.exporting);
  // Leaving a run / an export would abort it (prd 3.12.3: the user is told partial files stay).
  const showAbout =
    screen !== 'about' && screen !== 'unsupported' && screen !== 'processing' && !exporting;
  return (
    <header className="flex items-center justify-between gap-2">
      <p className="text-lg font-semibold">{t('app.title')}</p>
      {showAbout && (
        <button
          type="button"
          onClick={() => {
            go('about');
          }}
          className="rounded px-2 py-1 text-sm text-neutral-600 underline hover:text-neutral-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          data-testid="nav-about"
        >
          {t('app.nav.about')}
        </button>
      )}
    </header>
  );
}

/**
 * Asks the browser to confirm leaving the page (tab close, reload, Android back out of the app)
 * while a trip run or an export is in flight; nothing is registered otherwise.
 */
function useLeaveGuard(): void {
  const busy = useApp((s) => s.running || s.exporting);
  useEffect(() => {
    if (!busy) return;
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = ''; // older Chrome needs a set returnValue
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [busy]);
}

/** App shell: header, warnings, the blocking error (prd §4) or the current screen. */
export function App() {
  const screen = useApp((s) => s.screen);
  const error = useApp((s) => s.error);
  const warnings = useApp((s) => s.warnings);
  const dismissWarning = useApp((s) => s.dismissWarning);
  const reset = useApp((s) => s.reset);
  const Current = SCREENS[screen];
  useLeaveGuard();

  return (
    <main
      className="mx-auto flex min-h-dvh w-full max-w-3xl flex-col gap-4 p-4"
      data-screen={screen}
    >
      <Header />
      {screen !== 'unsupported' && <WarningList warnings={warnings} onDismiss={dismissWarning} />}
      {error !== null ? (
        <ErrorBanner error={error} variant="blocking" onRestart={reset} />
      ) : (
        <Current />
      )}
    </main>
  );
}
