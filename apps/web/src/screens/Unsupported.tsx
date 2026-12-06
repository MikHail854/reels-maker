import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';

/** Blocking screen when an essential browser API is missing (prd §4 `E_UNSUPPORTED_BROWSER`). */
export function Unsupported() {
  const missing = useApp((s) => s.missing);
  return (
    <section
      role="alert"
      className="flex flex-col gap-3 rounded-lg border border-red-300 bg-red-50 p-4 text-red-900"
      data-testid="screen-unsupported"
      data-code="E_UNSUPPORTED_BROWSER"
    >
      <h1 className="text-xl font-semibold">{t('unsupported.title')}</h1>
      <p>{t('error.E_UNSUPPORTED_BROWSER')}</p>
      <p className="text-xs opacity-80">{t('unsupported.missing', { list: missing.join(', ') })}</p>
    </section>
  );
}
