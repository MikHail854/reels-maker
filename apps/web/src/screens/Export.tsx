import { type AppError, isAppError } from '@trip-pack/core';
import {
  type ExportProgress,
  pickExportDirectory,
  supportsDirectoryExport,
  TRIP_NAME_PREFIX,
} from '@trip-pack/export-web';
import { useEffect, useMemo, useRef, useState } from 'react';

import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { ErrorBanner } from '../components/ErrorBanner';
import { ExportDialog } from '../components/ExportDialog';
import {
  type ExportDestination,
  type ExportJobResult,
  type NextPartInput,
  type NextZipPartJob,
  type PreparedZipPart,
  runExportJob,
} from '../export/exportJob';
import { type ExportChoice, exportSummary } from '../export/summary';
import { reportRunError } from '../pipeline/errors';
import { defaultExportName } from '../pipeline/exportWiring';
import { NAV_BUTTON } from './navButton';

/** A ZIP part that can be (re)built by a user click «Подготовить часть {k}» (prd 3.17.2). */
type PendingPart = {
  /** 1-based number of the part `run` builds. */
  readonly index: number;
  readonly partCount: number;
  readonly run: NextZipPartJob;
};

/** Part being built: shown in the progress label of a split ZIP. */
type RunningPart = { readonly index: number; readonly partCount: number } | null;

type Phase =
  | { readonly kind: 'setup' }
  | {
      readonly kind: 'running';
      readonly progress: ExportProgress | null;
      readonly part: RunningPart;
    }
  | { readonly kind: 'done'; readonly result: ExportJobResult }
  /** A ZIP part is built and waits for «Скачать часть {k}» (prd 3.17.2: fresh user gesture). */
  | { readonly kind: 'ready'; readonly prepared: PreparedZipPart }
  | {
      readonly kind: 'cancelled';
      readonly folderName: string | null;
      /** The ZIP part that was stopped: earlier parts stay downloaded (prd 3.17.2). */
      readonly resume: PendingPart | null;
    }
  | {
      readonly kind: 'failed';
      readonly error: AppError;
      readonly folderName: string | null;
      readonly resume: PendingPart | null;
    };

/** prd 3.17.2: originals (+ videos) on by default for both targets; ZIP is available everywhere. */
const INITIAL_CHOICE: ExportChoice = { target: 'zip', originals: true, includeVideos: true };

const PRIMARY =
  'self-start rounded-md bg-neutral-900 px-5 py-2 text-sm font-medium text-white hover:bg-neutral-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';

function folderOf(error: AppError): string | null {
  const name = error.details?.folderName;
  return typeof name === 'string' ? name : null;
}

/** Outcome phase of a failed / cancelled export, ZIP part or directory pick. */
function failurePhase(error: unknown, resume: PendingPart | null = null): Phase {
  const appError = isAppError(error) ? error : reportRunError(error, 'export');
  const folderName = folderOf(appError);
  if (appError.code === 'E_CANCELLED') return { kind: 'cancelled', folderName, resume };
  return { kind: 'failed', error: appError, folderName, resume };
}

/** The next ZIP part of a finished run, if any (prd 3.17.2). */
function pendingPart(result: ExportJobResult): PendingPart | null {
  if (result.kind !== 'zip' || result.nextPart === null) return null;
  const { index, partCount } = result.part;
  return { index: index + 1, partCount, run: result.nextPart };
}

function progressText(progress: ExportProgress | null, part: RunningPart): string {
  if (progress === null) return t('export.preparing');
  const { done, total } = progress;
  if (part === null || part.partCount <= 1) return t('export.progress', { done, total });
  return t('export.progress.part', { k: part.index, n: part.partCount, done, total });
}

function Progress({
  progress,
  part,
  onCancel,
}: {
  progress: ExportProgress | null;
  part: RunningPart;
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
        {progressText(progress, part)}
      </p>
      <button type="button" className={NAV_BUTTON} onClick={onCancel} data-testid="export-cancel">
        {t('export.cancel')}
      </button>
    </div>
  );
}

function doneText(result: ExportJobResult): string {
  if (result.kind === 'directory') {
    return t('export.done.directory', { name: result.folderName, n: result.fileCount });
  }
  if (result.part.partCount > 1) {
    return t('export.done.parts', { n: result.part.partCount, m: result.totalFiles });
  }
  return t('export.done.zip', { name: result.part.fileName, n: result.part.fileCount });
}

function DoneBody({ result }: { result: ExportJobResult }) {
  if (result.kind === 'zip' && result.nextPart !== null) {
    // prd 3.17.2: «Часть {k} скачана. Подготовить часть {k+1}»
    return (
      <div
        role="status"
        className="flex flex-col gap-1"
        data-testid="export-part-done"
        data-part={result.part.index}
        data-parts={result.part.partCount}
      >
        <span className="block text-lg font-semibold">
          {t('export.part.done', { k: result.part.index })}
        </span>
        <span className="text-sm text-neutral-700">
          {t('export.part.of', { n: result.part.partCount })}
        </span>
      </div>
    );
  }
  const files = result.kind === 'zip' ? result.totalFiles : result.fileCount;
  return (
    <p role="status" data-testid="export-done" data-files={files}>
      <span className="block text-lg font-semibold">{t('export.done')}</span>
      {doneText(result)}
    </p>
  );
}

function ReadyBody({ prepared }: { prepared: PreparedZipPart }) {
  return (
    <div
      role="status"
      className="flex flex-col gap-1"
      data-testid="export-part-ready"
      data-part={prepared.part.index}
      data-parts={prepared.part.partCount}
    >
      <span className="block text-lg font-semibold">
        {t('export.part.ready', { k: prepared.part.index })}
      </span>
      <span className="text-sm text-neutral-700">
        {t('export.part.of', { n: prepared.part.partCount })}
      </span>
    </div>
  );
}

function OutcomeBody({ phase }: { phase: ExportOutcomeProps['phase'] }) {
  if (phase.kind === 'done') return <DoneBody result={phase.result} />;
  if (phase.kind === 'ready') return <ReadyBody prepared={phase.prepared} />;
  return <FailureBody phase={phase} />;
}

function FailureBody({ phase }: { phase: Extract<Phase, { kind: 'cancelled' | 'failed' }> }) {
  return (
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

/** Props of {@link ExportOutcome}. */
export type ExportOutcomeProps = {
  readonly phase: Extract<Phase, { kind: 'done' | 'ready' | 'cancelled' | 'failed' }>;
  /** Builds a ZIP part (the next one, or the stopped one again; prd 3.17.2). */
  readonly onPart: (part: PendingPart) => void;
  /** Starts the download of a built ZIP part — called from the click itself (user gesture). */
  readonly onDownload: (prepared: PreparedZipPart) => void;
  readonly onAgain: () => void;
  readonly onReview: () => void;
};

function PartButton({ phase, onPart, onDownload }: ExportOutcomeProps) {
  if (phase.kind === 'ready') {
    const { prepared } = phase;
    return (
      <button
        type="button"
        className={PRIMARY}
        onClick={() => {
          onDownload(prepared);
        }}
        data-testid="export-download-part"
        data-part={prepared.part.index}
      >
        {t('export.part.download', { k: prepared.part.index })}
      </button>
    );
  }
  const pending = phase.kind === 'done' ? pendingPart(phase.result) : phase.resume;
  if (pending === null) return null;
  return (
    <button
      type="button"
      className={PRIMARY}
      onClick={() => {
        onPart(pending);
      }}
      data-testid="export-next-part"
      data-part={pending.index}
    >
      {t('export.part.prepare', { k: pending.index })}
    </button>
  );
}

/** Whether parts of a split ZIP are still to be saved (prd 3.17.2). */
function partsRemain(phase: ExportOutcomeProps['phase']): boolean {
  if (phase.kind === 'ready') return true;
  if (phase.kind === 'done') return pendingPart(phase.result) !== null;
  return phase.resume !== null;
}

/**
 * Outcome of an export run: done (for a split ZIP «Часть {k} скачана» + «Подготовить часть
 * {k+1}»), a built part waiting for «Скачать часть {k}» (prd 3.17.2), cancelled or failed (a
 * stopped ZIP part can be built again; earlier parts stay). While parts remain, a hint says that
 * leaving the screen means saving them again.
 */
export function ExportOutcome(props: ExportOutcomeProps) {
  const { phase, onAgain, onReview } = props;
  const remain = partsRemain(phase);
  const finished = phase.kind === 'done' && !remain;
  return (
    <div className="flex flex-col gap-3">
      <OutcomeBody phase={phase} />
      <div className="flex flex-wrap gap-2">
        <PartButton {...props} />
        {phase.kind !== 'ready' && (finished || phase.kind !== 'done') && (
          <button
            type="button"
            className={remain ? NAV_BUTTON : PRIMARY}
            onClick={onAgain}
            data-testid="export-again"
          >
            {t(phase.kind === 'done' ? 'export.again' : 'export.retry')}
          </button>
        )}
        <button
          type="button"
          className={NAV_BUTTON}
          onClick={onReview}
          data-testid="export-to-review"
        >
          {t('export.toReview')}
        </button>
      </div>
      {remain && (
        <p className="text-xs text-neutral-600" data-testid="export-leave-hint">
          {t('export.part.leaveHint')}
        </p>
      )}
    </div>
  );
}

/**
 * Export screen (prd 2.4, prd 3.12, prd 3.17.2): the dialog, then progress with cancel, then the
 * outcome (success / next ZIP part on click / cancelled with the partially written folder /
 * `E_EXPORT_FAILED` with its reason).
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

  // A built, not downloaded ZIP part is dropped when the screen is left (prd 3.17.2).
  useEffect(() => {
    if (phase.kind !== 'ready') return undefined;
    const { prepared } = phase;
    return () => {
      prepared.release();
    };
  }, [phase]);

  const defaultName = useMemo(
    () =>
      session === null || applied === null
        ? TRIP_NAME_PREFIX
        : defaultExportName(session, applied.plan),
    [session, applied],
  );
  const summary = useMemo(() => {
    if (session === null || applied === null) return null;
    const sizeOf = (itemId: string): number => session.ingest.files.get(itemId)?.size ?? 0;
    return exportSummary(applied.plan, new Set(applied.skipCarousels), choice, sizeOf);
  }, [session, applied, choice]);
  if (session === null || applied === null || summary === null) return null; // store routes to pick
  const tripName = editedName ?? defaultName;

  /** Runs one export job (a whole export, or one ZIP part = `resume` on failure). */
  const launch = (
    work: (input: NextPartInput) => Promise<Phase>,
    part: RunningPart,
    resume: PendingPart | null,
  ): void => {
    const job = new AbortController();
    controller.current = job;
    setExporting(true);
    setPhase({ kind: 'running', progress: null, part });
    work({
      signal: job.signal,
      onProgress: (progress) => {
        if (!job.signal.aborted) setPhase({ kind: 'running', progress, part });
      },
      trackResource,
    })
      .then((next) => {
        setPhase(next);
      })
      .catch((error: unknown) => {
        setPhase(failurePhase(error, resume));
      })
      .finally(() => {
        if (controller.current !== job) return; // a newer export owns the flag
        controller.current = null;
        setExporting(false);
      });
  };

  const run = (destination: ExportDestination): void => {
    const name = tripName.trim() === '' ? defaultName : tripName;
    launch(
      (input) =>
        runExportJob({ session, applied, tripName: name, destination, ...input }).then(
          (result): Phase => ({ kind: 'done', result }),
        ),
      null,
      null,
    );
  };

  // prd 3.17.2: each further part is built on a click «Подготовить часть {k}»…
  const runPart = (pending: PendingPart): void => {
    launch(
      (input) => pending.run(input).then((prepared): Phase => ({ kind: 'ready', prepared })),
      { index: pending.index, partCount: pending.partCount },
      pending,
    );
  };

  // …and downloaded on a second click, while its user activation is fresh.
  const onDownload = (prepared: PreparedZipPart): void => {
    try {
      setPhase({ kind: 'done', result: prepared.download() });
    } catch (error) {
      setPhase(failurePhase(error));
    }
  };

  const onStart = (): void => {
    const originals = choice.originals ? { includeVideos: choice.includeVideos } : null;
    if (choice.target === 'zip') {
      run({ kind: 'zip', originals });
      return;
    }
    // The picker needs the user gesture: called synchronously from the click (T15 note).
    pickExportDirectory().then(
      (directory) => {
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
        <Progress
          progress={phase.progress}
          part={phase.part}
          onCancel={() => controller.current?.abort()}
        />
      )}
      {(phase.kind === 'done' ||
        phase.kind === 'ready' ||
        phase.kind === 'cancelled' ||
        phase.kind === 'failed') && (
        <ExportOutcome
          phase={phase}
          onPart={runPart}
          onDownload={onDownload}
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
