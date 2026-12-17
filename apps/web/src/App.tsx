import { type ComponentType, Suspense, useEffect, useState } from 'react';

import { t } from './app/i18n/ru';
import { isChunkLoadError } from './app/errorKinds';
import { lazyScreen } from './app/lazyScreen';
import { type Screen, useApp } from './app/store';
import { AppHeader, ProductName } from './components/AppHeader';
import { ErrorBanner, WarningList } from './components/ErrorBanner';
import { ScreenBoundary } from './components/ScreenBoundary';
import { UndoRedoButtons } from './components/UndoRedoButtons';
import { Button } from './components/ui/Button';
import { Dialog } from './components/ui/Dialog';
import { SaveAllButton } from './review/SaveAllButton';
import { useTripName } from './review/useReviewData';
import { Pick } from './screens/Pick';
import { Processing } from './screens/Processing';
import { Unsupported } from './screens/Unsupported';

// Result screens (render-web previews, licences; export-web loads with the save dialog) load after the first run (T21:
// keeps the pick screen's bundle small).
const Review = lazyScreen(() => import('./screens/Review').then((m) => m.Review));
const Excluded = lazyScreen(() => import('./screens/Excluded').then((m) => m.Excluded));
const About = lazyScreen(() => import('./screens/About').then((m) => m.About));

/** Screen components by store screen. */
export type ScreenComponents = Readonly<Record<Screen, ComponentType>>;

const SCREENS: ScreenComponents = {
  unsupported: Unsupported,
  pick: Pick,
  processing: Processing,
  review: Review,
  excluded: Excluded,
  about: About,
};

/** Screens that lay out their own full-width columns (sidebar, prd 3.22.6, 3.22.9). */
const FULL_SCREENS: ReadonlySet<Screen> = new Set(['excluded', 'review']);

/** Product name on Review: asks before the open trip is closed; inert while a save runs. */
function RestartFromName() {
  const reset = useApp((s) => s.reset);
  const exporting = useApp((s) => s.exporting);
  const [asking, setAsking] = useState(false);
  const close = () => {
    setAsking(false);
  };
  return (
    <>
      <ProductName
        onHome={
          exporting
            ? undefined
            : () => {
                setAsking(true);
              }
        }
      />
      <Dialog
        title={t('app.restart.title')}
        open={asking}
        onClose={close}
        testId="restart-dialog"
        footer={
          <>
            <Button variant="ghost" onClick={close} data-testid="restart-cancel">
              {t('app.restart.cancel')}
            </Button>
            <Button variant="primary" onClick={reset} data-testid="restart-confirm">
              {t('app.restart')}
            </Button>
          </>
        }
      >
        <p>{t('app.restart.text')}</p>
      </Dialog>
    </>
  );
}

/**
 * Header of the Review screen (prd 3.22.6.1, 6.9, 3.24.1.6): product name, «Исключено · {n}»,
 * «Отменить» / «Повторить», theme toggle and «Сохранить все» from 1024 px; on phones the trip
 * name, «Отменить» / «Повторить», theme toggle and «Сохранить все».
 */
function ReviewHeader() {
  const go = useApp((s) => s.go);
  const excluded = useApp((s) => s.plan?.excluded.length ?? 0);
  const tripName = useTripName();
  return (
    <AppHeader
      leading={
        <>
          <p
            className="min-w-0 truncate text-base font-semibold tracking-[-0.01em] lg:hidden"
            data-testid="header-trip-name"
          >
            {tripName}
          </p>
          <div className="max-lg:hidden">
            <RestartFromName />
          </div>
        </>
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
          <UndoRedoButtons />
          <SaveAllButton className="order-last ml-1 max-sm:px-4" testId="save-all" />
        </>
      }
    />
  );
}

/**
 * Header of the Excluded screen (prd 3.22.9, 3.24.1.6): «← К поездке», «Отменить» / «Повторить»,
 * theme toggle, «Сохранить все».
 */
function ExcludedHeader() {
  const go = useApp((s) => s.go);
  return (
    <AppHeader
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
        <>
          <UndoRedoButtons />
          <SaveAllButton className="order-last ml-1" testId="excluded-save-all" />
        </>
      }
    />
  );
}

function Header() {
  const screen = useApp((s) => s.screen);
  const goHome = useApp((s) => s.goHome);
  if (screen === 'excluded') return <ExcludedHeader />;
  if (screen === 'review') return <ReviewHeader />;
  return <AppHeader onHome={screen === 'about' ? goHome : undefined} />;
}

/**
 * Asks the browser to confirm leaving the page (tab close, reload, Android back out of the app)
 * while a trip run or a save is in flight; nothing is registered otherwise.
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
            : 'mx-auto flex w-full max-w-3xl flex-col gap-4 p-4'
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
