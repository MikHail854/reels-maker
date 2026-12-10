import { type ComponentType, Suspense, useEffect } from 'react';

import { t } from './app/i18n/ru';
import { isChunkLoadError } from './app/errorKinds';
import { lazyScreen } from './app/lazyScreen';
import { type Screen, useApp } from './app/store';
import { AppHeader } from './components/AppHeader';
import { ErrorBanner, WarningList } from './components/ErrorBanner';
import { ScreenBoundary } from './components/ScreenBoundary';
import { Button } from './components/ui/Button';
import { useTripName } from './review/useReviewData';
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

/** Screens laid out with a sidebar (prd 3.22.9): wider main column and header row. */
const WIDE_SCREENS: ReadonlySet<Screen> = new Set(['excluded', 'review']);

/** Screens that lay out their own full-width columns (Review sidebar, prd 3.22.6). */
const FULL_SCREENS: ReadonlySet<Screen> = new Set(['review']);

/**
 * Header of the Review screen (prd 3.22.6.1, 6.9): product name, «Исключено · {n}», theme toggle
 * and «Сохранить все» from 1024 px; on phones the trip name, theme toggle and «Сохранить все».
 */
function ReviewHeader() {
  const go = useApp((s) => s.go);
  const excluded = useApp((s) => s.plan?.excluded.length ?? 0);
  const tripName = useTripName();
  return (
    <AppHeader
      full
      leading={
        <p className="min-w-0 truncate text-base font-semibold tracking-[-0.01em]">
          <span className="lg:hidden" data-testid="header-trip-name">
            {tripName}
          </span>
          <span className="max-lg:hidden">{t('app.title')}</span>
        </p>
      }
      actions={
        <>
          <Button
            variant="ghost"
            className="max-lg:hidden"
            onClick={() => {
              go('excluded');
            }}
            data-testid="nav-excluded"
          >
            {t('review.header.excluded', { n: excluded })}
          </Button>
          <Button
            variant="primary"
            className="order-last ml-1 max-sm:px-4"
            onClick={() => {
              go('export'); // the Export screen is the save entry until T64
            }}
            data-testid="save-all"
          >
            {t('review.saveAll')}
          </Button>
        </>
      }
    />
  );
}

/** Header of the Excluded screen (prd 3.22.9): «← К поездке», theme toggle, «Сохранить все». */
function ExcludedHeader() {
  const go = useApp((s) => s.go);
  return (
    <AppHeader
      wide
      leading={
        <Button
          variant="ghost"
          className="-ml-3"
          onClick={() => {
            go('review');
          }}
          data-testid="nav-back"
        >
          {t('excluded.backToTrip')}
        </Button>
      }
      actions={
        <Button
          variant="primary"
          className="order-last ml-1"
          onClick={() => {
            go('export'); // the Export screen is the save entry until T64
          }}
          data-testid="excluded-save-all"
        >
          {t('excluded.saveAll')}
        </Button>
      }
    />
  );
}

function Header() {
  const screen = useApp((s) => s.screen);
  const go = useApp((s) => s.go);
  const exporting = useApp((s) => s.exporting);
  if (screen === 'excluded') return <ExcludedHeader />;
  if (screen === 'review') return <ReviewHeader />;
  // Leaving a run / an export would abort it (prd 3.12.3: the user is told partial files stay).
  const showAbout =
    screen !== 'about' && screen !== 'unsupported' && screen !== 'processing' && !exporting;
  return (
    <AppHeader
      actions={
        showAbout && (
          <Button
            variant="ghost"
            onClick={() => {
              go('about');
            }}
            data-testid="nav-about"
          >
            {t('app.nav.about')}
          </Button>
        )
      }
    />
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
    <>
      <Header />
      <main
        className={
          FULL_SCREENS.has(screen) && error === null
            ? 'flex w-full flex-col'
            : `mx-auto flex w-full flex-col gap-4 p-4 ${WIDE_SCREENS.has(screen) ? 'max-w-6xl' : 'max-w-3xl'}`
        }
        data-screen={screen}
      >
        {screen !== 'unsupported' && (
          // Always mounted (polite live region); padded only on the full-width layout.
          <div
            className={
              FULL_SCREENS.has(screen) && error === null
                ? 'px-4 pt-4 lg:px-7 [&:has(>section:empty)]:hidden'
                : 'contents'
            }
          >
            <WarningList warnings={warnings} onDismiss={dismissWarning} />
          </div>
        )}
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
    </>
  );
}
