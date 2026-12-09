import { t } from '../app/i18n/ru';
import { type StageRow, stageRows } from '../app/progress';
import type { TripProgress } from '../pipeline/runTrip';

type ProgressStagesProps = { readonly progress: TripProgress | null };

/** Status mark of a stage (decorative; the status is also given as screen-reader text). */
function StageMark({ status }: { readonly status: StageRow['status'] }) {
  if (status === 'done') {
    return (
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.25"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d="M5 12.5l4.5 4.5L19 7.5" />
      </svg>
    );
  }
  const dot =
    status === 'active'
      ? 'h-2.5 w-2.5 bg-primary motion-safe:animate-pulse'
      : 'h-2 w-2 border border-muted';
  return (
    <span aria-hidden="true" className="flex h-4 w-4 items-center justify-center">
      <span className={`block rounded-full ${dot}`} />
    </span>
  );
}

const ROW_TEXT: Readonly<Record<StageRow['status'], string>> = {
  done: 'text-soft',
  active: 'text-ink font-medium',
  waiting: 'text-muted',
};

/** Pipeline stages with the active one's done/total (prd §5: live progress; prd 3.22.5 list). */
export function ProgressStages({ progress }: ProgressStagesProps) {
  const rows = stageRows(progress);
  return (
    <ol className="flex flex-col gap-2.5" data-testid="progress-stages">
      {rows.map((row) => (
        <li
          key={row.id}
          data-stage={row.id}
          data-status={row.status}
          className={ROW_TEXT[row.status]}
        >
          <div className="flex items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-2.5">
              <StageMark status={row.status} />
              <span>{t(row.label)}</span>
              <span className="sr-only">
                {row.status === 'done'
                  ? t('processing.stage.done')
                  : row.status === 'waiting'
                    ? t('processing.stage.waiting')
                    : ''}
              </span>
            </span>
            {row.done !== null && row.total !== null && (
              <span className="shrink-0 text-sm font-normal tabular-nums text-soft">
                {t('processing.count', { done: row.done, total: row.total })}
              </span>
            )}
          </div>
          {row.fromCache !== null && row.fromCache > 0 && (
            <p className="pl-6.5 text-xs font-normal text-muted">
              {t('processing.fromCache', { n: row.fromCache })}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}
