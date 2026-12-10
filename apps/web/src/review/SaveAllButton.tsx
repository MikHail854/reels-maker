import { lazy, Suspense, useState } from 'react';

import { t } from '../app/i18n/ru';
import { chunkLoadError } from '../app/errorKinds';
import { useApp } from '../app/store';
import { Button } from '../components/ui/Button';
import { hasSavableCarousels } from './savable';

// The dialog pulls in export-web (render + ZIP): loaded on the first open only.
const SaveAllDialog = lazy(() =>
  import('./SaveAllDialog').then(
    (m) => ({ default: m.SaveAllDialog }),
    (error: unknown) => {
      throw chunkLoadError(error);
    },
  ),
);

type SaveAllButtonProps = {
  readonly className: string;
  readonly testId: string;
};

/** Small spinning ring shown while a save runs (prd 3.24.3.3). */
function Spinner() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      aria-hidden="true"
      className="animate-spin motion-reduce:animate-none"
      data-testid="save-all-spinner"
    >
      <circle cx="12" cy="12" r="9" opacity="0.3" />
      <path d="M21 12a9 9 0 0 0-9-9" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Primary «Сохранить все» of the Review and Excluded headers (prd 3.22.6.1, 3.22.9): opens the
 * save-all dialog (prd 3.22.7.2); disabled when there is no carousel to save, and disabled with a
 * small spinner while any save runs (prd 3.24.3.3, store `exporting`).
 */
export function SaveAllButton({ className, testId }: SaveAllButtonProps) {
  const savable = useApp((s) => hasSavableCarousels(s.applied));
  const exporting = useApp((s) => s.exporting);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="primary"
        className={`${className} aria-disabled:cursor-not-allowed aria-disabled:opacity-50`}
        onClick={() => {
          if (!exporting) setOpen(true);
        }}
        // While a save runs the button is disabled via aria-disabled, not `disabled`: it stays
        // focusable, so closing the save-all dialog mid-run returns focus to it (prd 3.24.3.3).
        disabled={!savable}
        aria-disabled={exporting || undefined}
        aria-busy={exporting}
        data-testid={testId}
        data-exporting={exporting}
      >
        {exporting && <Spinner />}
        {t('review.saveAll')}
      </Button>
      {open && (
        <Suspense fallback={null}>
          <SaveAllDialog
            onClose={() => {
              setOpen(false);
            }}
          />
        </Suspense>
      )}
    </>
  );
}
