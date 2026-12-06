import type { AppError } from '@trip-pack/core';

import { errorIdText, errorText, t } from '../app/i18n/ru';
import type { WarningEntry } from '../app/store';

type ErrorBannerProps = {
  readonly error: AppError;
  /** `warning`: dismissable, polite live region; `blocking`: alert with "Начать заново". */
  readonly variant: 'warning' | 'blocking';
  readonly onDismiss?: () => void;
  readonly onRestart?: () => void;
};

/** One error or warning with its RU message (prd §4) and the error id when present. */
export function ErrorBanner({ error, variant, onDismiss, onRestart }: ErrorBannerProps) {
  const idText = errorIdText(error);
  const blocking = variant === 'blocking';
  return (
    <div
      role={blocking ? 'alert' : 'status'}
      data-testid={blocking ? 'error-blocking' : 'warning'}
      data-code={error.code}
      className={
        blocking
          ? 'flex flex-col gap-3 rounded-lg border border-red-300 bg-red-50 p-4 text-red-900'
          : 'flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900'
      }
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className={blocking ? 'text-base font-semibold' : 'text-sm'}>{errorText(error)}</p>
        {idText !== null && (
          <p className="text-xs opacity-80" data-testid="error-id">
            {idText}
          </p>
        )}
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          className="shrink-0 rounded px-2 py-1 text-sm underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-700"
        >
          {t('error.dismiss')}
        </button>
      )}
      {onRestart && (
        <button
          type="button"
          data-testid="restart"
          onClick={onRestart}
          className="self-start rounded-md bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700"
        >
          {t('app.restart')}
        </button>
      )}
    </div>
  );
}

type WarningListProps = {
  readonly warnings: ReadonlyArray<WarningEntry>;
  readonly onDismiss: (key: string) => void;
};

/** Run warnings, announced politely (aria-live), each dismissable. */
export function WarningList({ warnings, onDismiss }: WarningListProps) {
  return (
    <section aria-live="polite" className="flex flex-col gap-2 empty:hidden">
      {warnings.map((w) => (
        <ErrorBanner
          key={w.key}
          error={w.error}
          variant="warning"
          onDismiss={() => {
            onDismiss(w.key);
          }}
        />
      ))}
    </section>
  );
}
