import { type AppError, isAppError } from '@trip-pack/core';
import {
  type ExportProgress,
  pickExportDirectory,
  supportsDirectoryExport,
  TRIP_NAME_PREFIX,
} from '@trip-pack/export-web';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { ErrorBanner } from '../components/ErrorBanner';
import { ExportDialog } from '../components/ExportDialog';
import { type ExportDestination, type ExportJobResult, runExportJob } from '../export/exportJob';
import { type ExportChoice, exportSummary } from '../export/summary';
import { reportRunError } from '../pipeline/errors';
import { defaultExportName } from '../pipeline/exportWiring';
import { NAV_BUTTON } from './navButton';

type Phase =
  | { readonly kind: 'setup' }
  | { readonly kind: 'running'; readonly progress: ExportProgress | null }
  | { readonly kind: 'done'; readonly result: ExportJobResult }
  | { readonly kind: 'cancelled'; readonly folderName: string | null }
  | { readonly kind: 'failed'; readonly error: AppError; readonly folderName: string | null };

/** prd 2.4: videos go with the originals by default; ZIP is available everywhere. */
const INITIAL_CHOICE: ExportChoice = { target: 'zip', originals: false, includeVideos: true };

const PRIMARY =
  'self-start rounded-md bg-neutral-900 px-5 py-2 text-sm font-medium text-white hover:bg-neutral-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';

function folderOf(error: AppError): string | null {
  const name = error.details?.folderName;
  return typeof name === 'string' ? name : null;
}

/** Outcome phase of a failed / cancelled export or directory pick. */
function failurePhase(error: unknown): Phase {
  const appError = isAppError(error) ? error : reportRunError(error, 'export');
  const folderName = folderOf(appError);
  if (appError.code === 'E_CANCELLED') return { kind: 'cancelled', folderName };
  return { kind: 'failed', error: appError, folderName };
}

function Progress({
  progress,
  onCancel,
}: {
  progress: ExportProgress | null;
  onCancel: () => void;
}) {
  const total = progress?.total ?? 0;
  const done = progress?.done ?? 0;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  return (
    <div
      className="flex flex-col gap-3"
      data-testid="export-progress"
      data-done={done}
      data-total={total}
    >
      <div
        role="progressbar"
        aria-label={t('export.title')}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        className="h-2 w-full overflow-hidden rounded-full bg-neutral-200"
      >
        <div
          className="h-full bg-neutral-900 transition-[width]"
          style={{ width: `${String(pct)}%` }}
        />
      </div>
      <p className="text-sm" aria-live="polite">
        {progress === null ? t('export.preparing') : t('export.progress', { done, total })}
      </p>
      <button type="button" className={NAV_BUTTON} onClick={onCancel} data-testid="export-cancel">
        {t('export.cancel')}
      </button>
    </div>
  );
}

function Outcome({
  phase,
  onAgain,
  onReview,
}: {
  phase: Phase;
  onAgain: () => void;
  onReview: () => void;
}) {
  let body: ReactNode = null;
  if (phase.kind === 'done') {
    const { result } = phase;
    body = (
      <p role="status" data-testid="export-done" data-files={result.fileCount}>
        <span className="block text-lg font-semibold">{t('export.done')}</span>
        {result.kind === 'zip'
          ? t('export.done.zip', { name: result.fileName, n: result.fileCount })
          : t('export.done.directory', { name: result.folderName, n: result.fileCount })}
      </p>
    );
  } else if (phase.kind === 'cancelled' || phase.kind === 'failed') {
    body = (
      <div className="flex flex-col gap-2">
        {phase.kind === 'failed' ? (
          <ErrorBanner error={phase.error} variant="blocking" />
        ) : (
          <p role="status" data-testid="export-cancelled">
            {t('export.cancelled')}
          </p>
        )}
        {phase.folderName !== null && (
          <p className="text-sm" data-testid="export-partial">
            {t('export.partial', { name: phase.folderName })}
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {body}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={PRIMARY} onClick={onAgain} data-testid="export-again">
          {t(phase.kind === 'done' ? 'export.again' : 'export.retry')}
        </button>
        <button
          type="button"
          className={NAV_BUTTON}
          onClick={onReview}
          data-testid="export-to-review"
        >
          {t('export.toReview')}
        </button>
      </div>
    </div>
  );
}

/**
 * Export screen (prd 2.4, prd 3.12): the dialog, then progress with cancel, then the outcome
 * (success / cancelled with the partially written folder / `E_EXPORT_FAILED` with its reason).
 * Leaving the screen aborts a running export.
 */
export function Export() {
  const session = useApp((s) => s.session);
  const applied = useApp((s) => s.applied);
  const back = useApp((s) => s.back);
  const go = useApp((s) => s.go);
  const trackResource = useApp((s) => s.trackResource);
  const setExporting = useApp((s) => s.setExporting);
  const [directorySupported] = useState(supportsDirectoryExport);
  const [choice, setChoice] = useState<ExportChoice>(INITIAL_CHOICE);
  const [editedName, setEditedName] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'setup' });
  const controller = useRef<AbortController | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  const defaultName = useMemo(
    () =>
      session === null || applied === null
        ? TRIP_NAME_PREFIX
        : defaultExportName(session, applied.plan),
    [session, applied],
  );
  const summary = useMemo(
    () =>
      applied === null ? null : exportSummary(applied.plan, new Set(applied.skipCarousels), choice),
    [applied, choice],
  );
  if (session === null || applied === null || summary === null) return null; // store routes to pick
  const tripName = editedName ?? defaultName;

  const run = (destination: ExportDestination): void => {
    const job = new AbortController();
    controller.current = job;
    setExporting(true);
    setPhase({ kind: 'running', progress: null });
    runExportJob({
      session,
      applied,
      tripName: tripName.trim() === '' ? defaultName : tripName,
      destination,
      signal: job.signal,
      onProgress: (progress) => {
        if (!job.signal.aborted) setPhase({ kind: 'running', progress });
      },
      trackResource,
    })
      .then((result) => {
        setPhase({ kind: 'done', result });
      })
      .catch((error: unknown) => {
        setPhase(failurePhase(error));
      })
      .finally(() => {
        if (controller.current !== job) return; // a newer export owns the flag
        controller.current = null;
        setExporting(false);
      });
  };

  const onStart = (): void => {
    if (choice.target === 'zip') {
      run({ kind: 'zip' });
      return;
    }
    // The picker needs the user gesture: called synchronously from the click (T15 note).
    pickExportDirectory().then(
      (directory) => {
        const originals = choice.originals ? { includeVideos: choice.includeVideos } : null;
        run({ kind: 'directory', directory, originals });
      },
      (error: unknown) => {
        const next = failurePhase(error);
        setPhase(next.kind === 'cancelled' ? { kind: 'setup' } : next); // dialog dismissed
      },
    );
  };

  return (
    <section className="flex flex-col gap-4" data-testid="screen-export" data-phase={phase.kind}>
      {phase.kind !== 'running' && (
        <button type="button" className={NAV_BUTTON} onClick={back} data-testid="nav-back">
          {t('app.nav.back')}
        </button>
      )}
      <h1 className="text-2xl font-semibold">{t('export.title')}</h1>
      {phase.kind === 'setup' && (
        <ExportDialog
          choice={choice}
          onChoice={setChoice}
          directorySupported={directorySupported}
          tripName={tripName}
          onTripName={setEditedName}
          summary={summary}
          onStart={onStart}
        />
      )}
      {phase.kind === 'running' && (
        <Progress progress={phase.progress} onCancel={() => controller.current?.abort()} />
      )}
      {(phase.kind === 'done' || phase.kind === 'cancelled' || phase.kind === 'failed') && (
        <Outcome
          phase={phase}
          onAgain={() => {
            setPhase({ kind: 'setup' });
          }}
          onReview={() => {
            go('review');
          }}
        />
      )}
    </section>
  );
}
