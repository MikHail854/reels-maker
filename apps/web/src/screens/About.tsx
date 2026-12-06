import { DATA_AND_MODEL_NOTICES, type LicenseNotice, LIBRARY_NOTICES } from '../about/licenses';
import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { NAV_BUTTON } from './navButton';

const LINK =
  'text-blue-700 underline hover:text-blue-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';

function Notice({ notice }: { notice: LicenseNotice }) {
  return (
    <li className="flex flex-col gap-0.5" data-testid="about-notice" data-id={notice.id}>
      <p className="text-sm">
        <span className="font-medium">{notice.name}</span>
        {' — '}
        <span data-testid="about-license">{notice.license}</span>
      </p>
      <p className="text-xs text-neutral-600">{t(notice.noteKey)}</p>
      {notice.links.length > 0 && (
        <p className="flex flex-wrap gap-x-3 text-xs">
          {notice.links.map((link) => (
            <a
              key={link.href}
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              className={LINK}
            >
              {t(link.labelKey, link.name === undefined ? undefined : { name: link.name })}
            </a>
          ))}
        </p>
      )}
    </li>
  );
}

/**
 * About (prd 3.10, licences): purpose, privacy (files never leave the device, originals are
 * read-only) and third-party notices — GeoNames CC BY 4.0 attribution, models, libheif LGPL-3.0
 * with its licence texts, LUTs and runtime libraries (`packages/assets/LICENSES.md`).
 */
export function About() {
  const back = useApp((s) => s.back);
  return (
    <section className="flex flex-col gap-5" data-testid="screen-about">
      <button type="button" className={NAV_BUTTON} onClick={back} data-testid="nav-back">
        {t('app.nav.back')}
      </button>
      <h1 className="text-2xl font-semibold">{t('about.title')}</h1>
      <p className="text-base text-neutral-800">{t('about.purpose')}</p>

      <section className="flex flex-col gap-1" aria-labelledby="about-privacy">
        <h2 id="about-privacy" className="text-lg font-semibold">
          {t('about.privacy.title')}
        </h2>
        <p className="text-sm font-medium text-green-800" data-testid="about-privacy">
          {t('about.privacy')}
        </p>
        <p className="text-sm">{t('about.readonly')}</p>
        <p className="text-sm">{t('about.cache')}</p>
      </section>

      <section className="flex flex-col gap-2" aria-labelledby="about-licenses">
        <h2 id="about-licenses" className="text-lg font-semibold">
          {t('about.licenses.title')}
        </h2>
        <ul className="flex flex-col gap-3">
          {DATA_AND_MODEL_NOTICES.map((notice) => (
            <Notice key={notice.id} notice={notice} />
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-2" aria-labelledby="about-libraries">
        <h2 id="about-libraries" className="text-lg font-semibold">
          {t('about.libraries.title')}
        </h2>
        <ul className="flex flex-col gap-3">
          {LIBRARY_NOTICES.map((notice) => (
            <Notice key={notice.id} notice={notice} />
          ))}
        </ul>
      </section>
    </section>
  );
}
