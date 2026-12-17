import { useEffect } from 'react';

import { APP_INFO } from '../about/appInfo';
import {
  LEGAL_SECTIONS,
  LEGAL_TITLES,
  LEGAL_UPDATED,
  type LegalPageId,
  type LegalSection,
} from '../app/i18n/legalRu';
import { t } from '../app/i18n/ru';
import { closeLegalPage } from '../app/legalPage';
import { useApp } from '../app/store';
import { AppHeader } from '../components/AppHeader';
import { LinkOrTodo } from '../components/AppLinks';
import { PageLinks } from '../components/PageLinks';

function Section({ section }: { section: LegalSection }) {
  const last = section.paragraphs.length - 1;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">{section.title}</h2>
      {section.paragraphs.map((paragraph, i) => (
        <p key={paragraph}>
          {paragraph}
          {section.contact && i === last && (
            <>
              {' '}
              <LinkOrTodo link={APP_INFO.contact} />
            </>
          )}
        </p>
      ))}
    </section>
  );
}

/**
 * Privacy policy or terms of use at its own address (`?page=privacy`, `?page=terms`, see
 * `app/legalPage.ts`), so it can be linked from outside; the
 * open trip is kept.
 */
export function LegalPage({ page }: { page: LegalPageId }) {
  const title = LEGAL_TITLES[page];
  const goHome = useApp((s) => s.goHome);
  useEffect(() => {
    document.title = `${title} — ${t('app.title')}`;
    return () => {
      document.title = t('app.title');
    };
  }, [title]);
  return (
    <>
      <AppHeader
        onHome={() => {
          goHome();
          closeLegalPage();
        }}
      />
      <main
        className="mx-auto flex w-full max-w-[640px] flex-col gap-6 px-4 pt-8 pb-16"
        data-testid={`legal-${page}`}
      >
        <div className="flex flex-col gap-2">
          <h1 className="text-2xl font-semibold">{title}</h1>
          <p className="text-sm text-soft">{t('legal.updated', { date: LEGAL_UPDATED })}</p>
        </div>
        {LEGAL_SECTIONS[page].map((section) => (
          <Section key={section.title} section={section} />
        ))}
      </main>
      <PageLinks current={page} />
    </>
  );
}
