import { type KeyboardEvent, useRef, useState } from 'react';

import { t } from '../app/i18n/ru';
import { useDialogFocus } from './ui/useDialogFocus';
import { PhotoThumb } from './SlideThumb';

/** Alternates shown per page (long chapters, prd §5). */
const ALTERNATES_PAGE = 48;

const BUTTON =
  'rounded-md border border-neutral-300 px-3 py-1.5 text-sm font-medium hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';

type AlternatesDrawerProps = {
  /** Alternates of the carousel (prd 3.7.5 / 3.7b.9), best first. */
  readonly alternates: ReadonlyArray<string>;
  /** Excluded near-duplicates among them (marked; choosing one also restores it, prd 2.3). */
  readonly nearDuplicates: ReadonlySet<string>;
  readonly onChoose: (itemId: string) => void;
  /** Opens the full-screen preview over the alternates at `index` (prd 3.11.5). */
  readonly onOpen: (index: number) => void;
  readonly onClose: () => void;
};

/**
 * "Заменить слайд" (prd 3.11.2): a modal list of the carousel's alternates; each can be chosen
 * or opened full screen to look at it. Esc or a click on the backdrop closes; focus is trapped and restored.
 */
export function AlternatesDrawer({
  alternates,
  nearDuplicates,
  onChoose,
  onOpen,
  onClose,
}: AlternatesDrawerProps) {
  const ref = useRef<HTMLDivElement>(null);
  const trapTab = useDialogFocus(ref);
  const [shown, setShown] = useState(ALTERNATES_PAGE);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    trapTab(event);
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/50 sm:items-center"
      onMouseDown={(event) => {
        // Only the dimmed backdrop itself, not the panel or a preview opened from it.
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="alternates-title"
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="flex max-h-[85dvh] w-full max-w-3xl flex-col gap-3 rounded-t-xl bg-white p-4 sm:rounded-xl"
        data-testid="alternates-drawer"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="alternates-title" className="text-lg font-semibold">
            {t('review.alternates.title')}
          </h2>
          <button type="button" onClick={onClose} className={BUTTON} data-testid="alternates-close">
            {t('review.alternates.close')}
          </button>
        </div>
        {alternates.length === 0 ? (
          <p className="text-sm text-neutral-600">{t('review.alternates.empty')}</p>
        ) : (
          <ul className="grid min-h-0 grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-5">
            {alternates.slice(0, shown).map((id, index) => (
              <li
                key={id}
                className="flex flex-col gap-1"
                data-testid="alternate"
                data-item-id={id}
              >
                <div className="relative">
                  <PhotoThumb
                    itemId={id}
                    label={t('review.photo.open', { n: index + 1 })}
                    onOpen={() => {
                      onOpen(index);
                    }}
                    testId="alternate-open"
                  />
                  {nearDuplicates.has(id) && (
                    <span className="absolute top-1 left-1 rounded bg-amber-200 px-1 text-xs text-amber-900">
                      {t('review.alternates.nearDuplicate')}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onChoose(id);
                  }}
                  className={BUTTON}
                  data-testid="alternate-choose"
                >
                  {t('review.alternates.choose')}
                </button>
              </li>
            ))}
          </ul>
        )}
        {alternates.length > shown && (
          <button
            type="button"
            onClick={() => {
              setShown((n) => n + ALTERNATES_PAGE);
            }}
            className={`${BUTTON} self-center`}
          >
            {t('review.photos.more')}
          </button>
        )}
      </div>
    </div>
  );
}
