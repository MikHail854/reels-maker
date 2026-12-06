import { type ComponentType, Suspense, useEffect } from 'react';

import { t } from './app/i18n/ru';
import { isChunkLoadError } from './app/errorKinds';
import { lazyScreen } from './app/lazyScreen';
import { type Screen, useApp } from './app/store';
import { ErrorBanner, WarningList } from './components/ErrorBanner';
import { ScreenBoundary } from './components/ScreenBoundary';
import { Pick } from './screens/Pick';
import { Processing } from './screens/Processing';
import { Unsupported } from './screens/Unsupported';

// Result screens (render-web previews, export-web, licences) load after the first run (T21:
// keeps the pick screen's bundle small).
const Review = lazyScreen(() => import('./screens/Review').then((m) => m.Review));
const Excluded = lazyScreen(() => import('./screens/Excluded').then((m) => m.Excluded));
const Export = lazyScreen(() => import('./screens/Export').then((m) => m.Export));
const About = lazyScreen(() => import('./screens/About').then((m) => m.About));

/** Screen components by store screen. */
export type ScreenComponents = Readonly<Record<Screen, ComponentType>>;

const SCREENS: ScreenComponents = {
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

/** Props of {@link App}; both are replaced in tests only. */
export type AppProps = {
  readonly screens?: ScreenComponents;
  /** Restart after a chunk load failure (default: `location.reload()`). */
  readonly reload?: () => void;
};

/**
 * App shell: header, warnings, the blocking error (prd §4) or the current screen inside an error
 * boundary. «Начать заново» resets the store, or reloads the page after a chunk load failure
 * (React.lazy keeps the rejected import).
 */
export function App({ screens = SCREENS, reload = () => location.reload() }: AppProps) {
  const screen = useApp((s) => s.screen);
  const error = useApp((s) => s.error);
  const warnings = useApp((s) => s.warnings);
  const dismissWarning = useApp((s) => s.dismissWarning);
  const reset = useApp((s) => s.reset);
  const reportError = useApp((s) => s.reportError);
  const Current = screens[screen];
  useLeaveGuard();

  return (
    <main
      className="mx-auto flex min-h-dvh w-full max-w-3xl flex-col gap-4 p-4"
      data-screen={screen}
    >
      <Header />
      {screen !== 'unsupported' && <WarningList warnings={warnings} onDismiss={dismissWarning} />}
      {error !== null ? (
        <ErrorBanner
          error={error}
          variant="blocking"
          onRestart={isChunkLoadError(error) ? reload : reset}
        />
      ) : (
        <ScreenBoundary
          key={screen}
          onError={(e) => {
            reportError(e, `screen ${screen}`);
          }}
        >
          <Suspense fallback={<p aria-busy="true">{t('viewer.loading')}</p>}>
            <Current />
          </Suspense>
        </ScreenBoundary>
      )}
    </main>
  );
}
