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

/**
 * Primary «Сохранить все» of the Review and Excluded headers (prd 3.22.6.1, 3.22.9): opens the
 * save-all dialog (prd 3.22.7.2); disabled when there is no carousel to save.
 */
export function SaveAllButton({ className, testId }: SaveAllButtonProps) {
  const savable = useApp((s) => hasSavableCarousels(s.applied));
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="primary"
        className={className}
        onClick={() => {
          setOpen(true);
        }}
        disabled={!savable}
        data-testid={testId}
      >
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
