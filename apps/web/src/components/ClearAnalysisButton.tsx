import { useState } from 'react';

import { t } from '../app/i18n/ru';
import { resetAnalysisCache } from '../pipeline/services';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

export type ClearAnalysisButtonProps = {
  /** Button text and dialog title. */
  readonly label: string;
  readonly doneText: string;
  readonly disabled?: boolean;
  readonly variant?: 'secondary' | 'ghost';
  /** Called with `true` while the data is being deleted. */
  readonly onBusyChange?: (busy: boolean) => void;
};

/** Deletes the stored analysis results after a confirmation; user files are never touched. */
export function ClearAnalysisButton({
  label,
  doneText,
  disabled = false,
  variant = 'ghost',
  onBusyChange,
}: ClearAnalysisButtonProps) {
  const [state, setState] = useState<'idle' | 'confirm' | 'clearing' | 'done' | 'failed'>('idle');
  const clearing = state === 'clearing';

  const clear = async () => {
    setState('clearing');
    onBusyChange?.(true);
    try {
      await resetAnalysisCache();
      setState('done');
    } catch {
      setState('failed');
    } finally {
      onBusyChange?.(false);
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant={variant}
          size="sm"
          disabled={clearing || disabled}
          onClick={() => {
            setState('confirm');
          }}
          data-testid="clear-analysis"
        >
          {label}
        </Button>
        <span role="status" className="text-sm text-muted" data-testid="clear-analysis-status">
          {state === 'done' ? doneText : state === 'failed' ? t('pick.cacheFailed') : null}
        </span>
      </div>
      <Dialog
        title={label}
        open={state === 'confirm' || clearing}
        dismissible={!clearing}
        onClose={() => {
          setState('idle');
        }}
        footer={
          <>
            <Button
              variant="ghost"
              disabled={clearing}
              onClick={() => {
                setState('idle');
              }}
            >
              {t('pick.cancelCache')}
            </Button>
            <Button
              variant="primary"
              disabled={clearing}
              data-testid="confirm-clear-analysis"
              onClick={() => void clear()}
            >
              {clearing ? t('pick.clearing') : t('pick.confirmCache')}
            </Button>
          </>
        }
      >
        <p>{t('pick.cacheExplain')}</p>
      </Dialog>
    </>
  );
}
