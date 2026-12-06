import { t } from '../app/i18n/ru';
import { stageRows } from '../app/progress';
import type { TripProgress } from '../pipeline/runTrip';

type ProgressStagesProps = { readonly progress: TripProgress | null };

const MARKS = { done: '✓', active: '…', waiting: '·' } as const;

/** Pipeline stages with the active one's done/total (prd §5: live progress). */
export function ProgressStages({ progress }: ProgressStagesProps) {
  const rows = stageRows(progress);
  return (
    <ol className="flex flex-col gap-3" data-testid="progress-stages">
      {rows.map((row) => (
        <li
          key={row.id}
          data-stage={row.id}
          data-status={row.status}
          className={row.status === 'waiting' ? 'text-neutral-400' : 'text-neutral-900'}
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="flex items-baseline gap-2">
              <span aria-hidden="true" className="w-4 text-center">
                {MARKS[row.status]}
              </span>
              <span className={row.status === 'active' ? 'font-medium' : ''}>{t(row.label)}</span>
              <span className="sr-only">
                {row.status === 'done'
                  ? t('processing.stage.done')
                  : row.status === 'waiting'
                    ? t('processing.stage.waiting')
                    : ''}
              </span>
            </span>
            {row.done !== null && row.total !== null && (
              <span className="text-sm tabular-nums text-neutral-600">
                {t('processing.count', { done: row.done, total: row.total })}
              </span>
            )}
          </div>
          {row.status === 'active' && row.done !== null && row.total !== null && row.total > 0 && (
            <progress
              className="mt-1 h-2 w-full"
              max={row.total}
              value={row.done}
              aria-label={t(row.label)}
            />
          )}
          {row.fromCache !== null && row.fromCache > 0 && (
            <p className="text-xs text-neutral-500">
              {t('processing.fromCache', { n: row.fromCache })}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}
