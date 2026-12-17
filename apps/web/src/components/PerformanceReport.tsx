import { useState } from 'react';
import { t } from '../app/i18n/ru';
import { performanceText } from '../pipeline/performanceReport';
import type { TripSession } from '../pipeline/session';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

export function PerformanceReport({ session }: { session: TripSession }) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  if (!session.timings) return null;
  const photos = open ? session.items.filter((item) => item.kind === 'photo').length : 0;
  const report = open
    ? performanceText(
        session.timings,
        session.stats,
        photos,
        session.items.length - photos,
        session.itemErrors.length,
        session.warnings.length,
      )
    : '';
  async function copy() {
    try {
      await navigator.clipboard.writeText(report);
      setMessage(t('perf.copied'));
    } catch {
      setMessage(t('perf.failed'));
    }
  }
  return (
    <>
      <Button
        variant="ghost"
        data-testid="performance-report"
        onClick={() => {
          setMessage('');
          setOpen(true);
        }}
      >
        {t('perf.title')}
      </Button>
      <Dialog
        open={open}
        title={t('perf.title')}
        onClose={() => setOpen(false)}
        testId="performance-dialog"
        footer={
          <>
            <span role="status" className="text-sm">
              {message}
            </span>
            <Button variant="primary" data-testid="copy-performance" onClick={() => void copy()}>
              {t('perf.copy')}
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">{t('perf.info')}</p>
        <pre
          className="whitespace-pre-wrap select-text text-sm tabular-nums"
          data-testid="performance-text"
        >
          {report}
        </pre>
      </Dialog>
    </>
  );
}
