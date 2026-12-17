import { LEGAL_TITLES, type LegalPageId } from '../app/i18n/legalRu';
import { t } from '../app/i18n/ru';
import { closeLegalPage, legalPageHref, openLegalPage } from '../app/legalPage';
import { useApp } from '../app/store';
import { FOCUS_RING } from './ui/styles';

export type InfoPage = 'about' | LegalPageId;

const ITEM = `cursor-pointer rounded-ctl py-2.5 hover:text-ink hover:underline aria-[current]:text-ink aria-[current]:underline ${FOCUS_RING}`;

function LegalLink({ page, current }: { page: LegalPageId; current: boolean }) {
  return (
    <a
      href={legalPageHref(page)}
      aria-label={LEGAL_TITLES[page]}
      aria-current={current ? 'page' : undefined}
      className={ITEM}
      onClick={(event) => {
        // A modified click (new tab, new window) is left to the browser.
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        openLegalPage(page);
      }}
    >
      <span className="sm:hidden">{t(`links.${page}.short`)}</span>
      <span className="max-sm:hidden">{LEGAL_TITLES[page]}</span>
    </a>
  );
}

/**
 * Bar fixed to the bottom of the start page and of the information pages («О программе», privacy
 * policy, terms). The links keep their place on all of them, so one can switch without moving the
 * pointer; on an information page («current») «Назад» next to them returns to the start page, or
 * to the open trip. The page needs bottom padding for the bar (48 px).
 */
export function PageLinks({ current }: { current?: InfoPage }) {
  const go = useApp((s) => s.go);
  const goHome = useApp((s) => s.goHome);
  const leaveLegalPage = () => {
    if (current === 'privacy' || current === 'terms') closeLegalPage();
  };
  return (
    <nav
      aria-label={t('links.label')}
      // The line separates the text scrolling under the bar; the start page has none to separate.
      className={`fixed inset-x-0 bottom-0 z-20 flex h-12 items-center justify-center border-t bg-page text-xs text-soft ${
        current === undefined ? 'border-transparent' : 'border-line'
      }`}
      data-testid="page-links"
    >
      <div className="flex items-center gap-x-4 sm:relative sm:gap-x-5">
        {current !== undefined && (
          <button
            type="button"
            aria-label={t('app.nav.back')}
            className={`absolute left-4 inline-flex h-8 min-w-11 cursor-pointer items-center justify-center gap-1.5 rounded-ctl border border-btn-line bg-btn px-3 text-[13px] font-medium text-btn-fg hover:bg-sel sm:right-full sm:left-auto sm:mr-5 ${FOCUS_RING}`}
            onClick={() => {
              goHome();
              leaveLegalPage();
            }}
            data-testid="nav-back"
          >
            <span aria-hidden="true">←</span>
            <span className="max-sm:hidden">{t('app.nav.back')}</span>
          </button>
        )}
        <button
          type="button"
          aria-current={current === 'about' ? 'page' : undefined}
          className={ITEM}
          onClick={() => {
            go('about');
            leaveLegalPage();
          }}
          data-testid="nav-about"
        >
          {t('app.nav.about')}
        </button>
        <LegalLink page="privacy" current={current === 'privacy'} />
        <LegalLink page="terms" current={current === 'terms'} />
      </div>
    </nav>
  );
}
