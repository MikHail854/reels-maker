import { t } from './app/i18n/ru';

export function App() {
  const isolated = globalThis.crossOriginIsolated;

  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col gap-4 p-4">
      <h1 className="text-2xl font-semibold">{t('app.title')}</h1>
      <p className="text-base text-neutral-700">{t('app.tagline')}</p>
      <p
        data-testid="isolation-status"
        data-isolated={isolated ? 'true' : 'false'}
        className={isolated ? 'text-sm text-green-700' : 'text-sm text-red-700'}
      >
        {isolated ? t('env.isolation.enabled') : t('env.isolation.disabled')}
      </p>
    </main>
  );
}
