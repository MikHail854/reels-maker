import type { AppliedPlan } from '@trip-pack/core';
import { useMemo, useState } from 'react';

import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { ErrorBanner } from '../components/ErrorBanner';
import { Button } from '../components/ui/Button';
import { Dialog } from '../components/ui/Dialog';
import { ProgressBar } from '../components/ui/ProgressBar';
import { Segmented } from '../components/ui/Segmented';
import { FOCUS_RING } from '../components/ui/styles';
import type { ExportJobResult } from '../export/exportJob';
import { type ExportSummary, exportSummary } from '../export/summary';
import { saveCarouselJobs } from '../pipeline/exportWiring';
import type { TripSession } from '../pipeline/session';
import { FORMAT_OPTIONS } from './formatOptions';
import { progressText, summaryLine } from './saveAllText';
import { readSaveCapabilities, type SaveAllTarget } from './saveTarget';
import { useDefaultTripName, useTripName } from './useReviewData';
import { withTripName } from './tripName';
import {
  type OutcomePhase,
  partsRemain,
  pendingPart,
  type SaveAll,
  type SaveAllDeps,
  type SaveAllPhase,
  useSaveAll,
} from './useSaveAll';

const INPUT = `h-10 rounded-ctl border border-btn-line bg-btn px-3 text-sm text-ink ${FOCUS_RING}`;

/** The layout note with the first folder names, ZIP wording (prd 3.22.7.2, prd 3.24.2.3). */
function layoutNote(folders: ReadonlyArray<{ folder: string; number: string }>): string | null {
  const [first, second] = folders;
  if (first === undefined) return null;
  if (second === undefined) return t('save.all.noteOne', { first: first.folder });
  return t('save.all.note', { first: first.folder, next: second.number });
}

type SetupProps = {
  readonly summary: ExportSummary;
  readonly note: string | null;
  readonly name: string;
  readonly onName: (name: string) => void;
};

/** Setup: what is saved, the trip name, the slide format, the layout note and privacy. */
function SetupBody({ summary, note, name, onName }: SetupProps) {
  const format = useApp((s) => s.settings.format);
  const changeSettings = useApp((s) => s.changeSettings);
  return (
    <div className="flex flex-col gap-4">
      <p
        className="text-sm text-soft"
        data-testid="save-all-summary"
        data-carousels={summary.carousels}
        data-slides={summary.slides}
        data-bytes={summary.estimatedBytes}
        data-parts={summary.zipParts}
      >
        {summaryLine(summary)}
      </p>
      {summary.skippedCarousels > 0 && (
        <p className="-mt-2 text-xs text-muted" data-testid="save-all-skipped">
          {t('save.all.skipped', { n: summary.skippedCarousels })}
        </p>
      )}
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="font-medium">{t('save.all.name')}</span>
        <input
          type="text"
          value={name}
          onChange={(e) => {
            onName(e.target.value);
          }}
          className={INPUT}
          aria-describedby="save-all-name-hint"
          data-testid="save-all-name"
        />
        <span id="save-all-name-hint" className="text-xs text-muted">
          {t('save.all.nameHint')}
        </span>
      </label>
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium" aria-hidden="true">
          {t('save.all.format')}
        </span>
        <Segmented
          label={t('save.all.format')}
          options={FORMAT_OPTIONS}
          value={format}
          onChange={(value) => {
            changeSettings({ format: value }); // prd 3.22.3: the same setting as the review
          }}
          tone="dialog"
          size="sm"
          className="self-start"
        />
        {format === 'original' && (
          <p className="text-xs text-muted">{t('review.format.originalHint')}</p>
        )}
      </div>
      {note !== null && <p className="text-[13px] text-soft">{note}</p>}
      {summary.zipParts > 1 && (
        <p className="text-[13px] text-soft" data-testid="save-all-parts">
          {t('save.all.parts', { n: summary.zipParts })}
        </p>
      )}
      {summary.files === 0 && (
        <p className="text-sm" data-testid="save-all-nothing">
          {t('save.all.nothing')}
        </p>
      )}
      <p className="text-xs text-muted" data-testid="save-all-privacy">
        {t('save.all.privacy')}
      </p>
    </div>
  );
}

/**
 * Progress of a running save (prd 3.24.3.2): the shared bar and the count; the per-slide count is
 * not a live region (the start is announced by {@link SaveAllContent}, prd 3.24.3.3).
 */
function ProgressBody({ phase }: { phase: Extract<SaveAllPhase, { kind: 'running' }> }) {
  const total = phase.progress?.total ?? 0;
  const done = phase.progress?.done ?? 0;
  const zip = phase.target === 'zip';
  return (
    <div
      className="flex flex-col gap-3"
      data-testid="save-all-progress"
      data-done={done}
      data-total={total}
      data-part={phase.part?.index ?? 1}
      data-parts={phase.part?.partCount ?? 1}
      data-target={phase.target}
    >
      <ProgressBar
        value={done}
        max={total}
        label={t(zip ? 'save.downloadLabel' : 'save.progressLabel')}
        tone="dialog"
      />
      <p className="text-sm" data-testid="save-all-progress-text">
        {progressText(phase)}
      </p>
    </div>
  );
}

function doneText(result: ExportJobResult): string {
  if (result.kind === 'directory') {
    return t('save.done.directory', { name: result.folderName, n: result.fileCount });
  }
  if (result.part.partCount > 1) {
    return t('save.done.parts', { n: result.part.partCount, m: result.totalFiles });
  }
  return t('save.done.zip', { name: result.part.fileName, n: result.part.fileCount });
}

function PartStatus({
  testId,
  title,
  partCount,
  index,
}: {
  testId: string;
  title: string;
  partCount: number;
  index: number;
}) {
  return (
    <div
      role="status"
      className="flex flex-col gap-1"
      data-testid={testId}
      data-part={index}
      data-parts={partCount}
    >
      <span className="text-base font-semibold">{title}</span>
      <span className="text-sm text-soft">{t('save.part.of', { n: partCount })}</span>
    </div>
  );
}

/** Outcome: done (or «Часть {k} скачана»), a built part, cancelled or failed. */
function OutcomeBody({ phase }: { phase: OutcomePhase }) {
  if (phase.kind === 'ready') {
    const { index, partCount } = phase.prepared.part;
    return (
      <PartStatus
        testId="save-all-part-ready"
        title={t('save.part.ready', { k: index })}
        index={index}
        partCount={partCount}
      />
    );
  }
  if (phase.kind === 'done') {
    const { result } = phase;
    if (result.kind === 'zip' && result.nextPart !== null) {
      return (
        <PartStatus
          testId="save-all-part-done"
          title={t('save.part.done', { k: result.part.index })}
          index={result.part.index}
          partCount={result.part.partCount}
        />
      );
    }
    const files = result.kind === 'zip' ? result.totalFiles : result.fileCount;
    return (
      <p
        role="status"
        className="flex flex-col gap-1"
        data-testid="save-all-done"
        data-files={files}
      >
        <span className="text-base font-semibold">{t('save.done')}</span>
        <span className="text-sm">{doneText(result)}</span>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {phase.kind === 'failed' ? (
        <ErrorBanner error={phase.error} variant="blocking" />
      ) : (
        <p role="status" data-testid="save-all-cancelled">
          {t('save.cancelled')}
        </p>
      )}
      {phase.folderName !== null && (
        <p className="text-sm" data-testid="save-all-partial">
          {t('save.partial', { name: phase.folderName })}
        </p>
      )}
    </div>
  );
}

/** «Подготовить часть {k}» / «Скачать часть {k}» of a split ZIP (prd 3.17.2). */
function PartButton({ phase, save }: { phase: OutcomePhase; save: SaveAll }) {
  if (phase.kind === 'ready') {
    const { prepared } = phase;
    return (
      <Button
        variant="primary"
        onClick={() => {
          save.download(prepared);
        }}
        data-testid="save-all-download-part"
        data-part={prepared.part.index}
      >
        {t('save.part.download', { k: prepared.part.index })}
      </Button>
    );
  }
  const pending = phase.kind === 'done' ? pendingPart(phase.result) : phase.resume;
  if (pending === null) return null;
  return (
    <Button
      variant="primary"
      onClick={() => {
        save.runPart(pending);
      }}
      data-testid="save-all-next-part"
      data-part={pending.index}
    >
      {t('save.part.prepare', { k: pending.index })}
    </Button>
  );
}

type FooterProps = {
  readonly save: SaveAll;
  /** `showDirectoryPicker` exists: «Сохранить в папку…» is offered (prd 3.24.2.3). */
  readonly directory: boolean;
  readonly canStart: boolean;
  readonly onStart: (target: SaveAllTarget) => void;
  readonly onClose: () => void;
};

function Footer({ save, directory, canStart, onStart, onClose }: FooterProps) {
  const { phase } = save;
  if (phase.kind === 'setup') {
    return (
      <>
        <Button onClick={onClose} data-testid="save-all-dismiss">
          {t('save.all.dismiss')}
        </Button>
        {directory && (
          <Button
            variant="ghost"
            onClick={() => {
              onStart('directory');
            }}
            disabled={!canStart}
            data-testid="save-all-folder"
            data-target="directory"
          >
            {t('save.all.folder')}
          </Button>
        )}
        <Button
          variant="primary"
          onClick={() => {
            onStart('zip');
          }}
          disabled={!canStart}
          data-testid="save-all-start"
          data-target="zip"
        >
          {t('save.all.zip')}
        </Button>
      </>
    );
  }
  if (phase.kind === 'running') {
    return (
      <Button onClick={save.cancel} data-testid="save-all-cancel">
        {t('save.cancel')}
      </Button>
    );
  }
  const remain = partsRemain(phase);
  const finished = phase.kind === 'done' && !remain;
  return (
    <>
      <Button onClick={onClose} data-testid="save-all-close">
        {t('save.close')}
      </Button>
      {phase.kind !== 'ready' && (finished || phase.kind !== 'done') && (
        <Button
          variant={remain ? 'secondary' : 'primary'}
          onClick={save.again}
          data-testid="save-all-again"
        >
          {t(phase.kind === 'done' ? 'save.again' : 'save.retry')}
        </Button>
      )}
      <PartButton phase={phase} save={save} />
    </>
  );
}

/** Props of {@link SaveAllDialog}. */
export type SaveAllDialogProps = {
  readonly onClose: () => void;
  /** Replaces the browser / save dependencies (tests only). */
  readonly deps?: Partial<SaveAllDeps> & { readonly directory?: boolean };
};

type ContentProps = SaveAllDialogProps & {
  readonly session: TripSession;
  readonly applied: AppliedPlan;
};

/** Body + footer of the open dialog. */
function SaveAllContent({ onClose, deps, session, applied }: ContentProps) {
  const setOverrides = useApp((s) => s.setOverrides);
  const defaultName = useDefaultTripName();
  const shownName = useTripName();
  const [name, setName] = useState<string | null>(null);
  const [directory] = useState<boolean>(() => deps?.directory ?? readSaveCapabilities().directory);
  const [scope, setScope] = useState('');
  const trip = applied.plan.trips?.find((t) => t.key === scope);
  const jobs = useMemo(
    () =>
      saveCarouselJobs(session, applied.plan).filter(
        (j) => !trip || j.key === trip.key || trip.chapterIds.includes(j.key),
      ),
    [session, applied, trip],
  );
  // prd 3.24.2.3: the primary action is the ZIP, so the summary counts its parts
  const summary = useMemo(
    () =>
      exportSummary(
        jobs,
        applied.skipCarousels.filter((k) => !trip || k === trip.key || trip.chapterIds.includes(k))
          .length,
        { target: 'zip' },
      ),
    [jobs, applied, trip],
  );
  const save = useSaveAll({
    session,
    applied,
    carousels: jobs,
    zipParts: summary.zipParts,
    ...(deps === undefined ? {} : { deps }),
  });
  const typed =
    name ??
    trip?.name ??
    (applied.plan.trips ? (session.overrides.tripName ?? 'Мои поездки') : shownName);
  const { phase } = save;

  const onStart = (target: SaveAllTarget): void => {
    const tripName = typed.trim() === '' ? defaultName : typed.trim();
    save.start(tripName, target, () => {
      // prd 3.22.7.4: persisted once the save starts (not when the folder picker is dismissed)
      if (!trip) setOverrides((o) => withTripName(o, typed, defaultName));
    });
  };
  // A running save is stopped by «Отменить» only, so the user always sees the outcome and,
  // for a folder, where the partial files are (prd 3.12.3): no Esc / overlay / ✕ close meanwhile.
  const running = phase.kind === 'running';

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!running}
      title={t('save.all.title')}
      testId="save-all-dialog"
      footer={
        <Footer
          save={save}
          directory={directory}
          canStart={summary.files > 0}
          onStart={onStart}
          onClose={onClose}
        />
      }
    >
      <div data-testid="save-all-body" data-phase={phase.kind} className="contents">
        {phase.kind === 'setup' && (
          <>
            {applied.plan.trips && (
              <label className="flex flex-col gap-2 text-sm">
                Что сохранить
                <select
                  className="rounded-btn border border-line bg-page p-3"
                  value={scope}
                  onChange={(e) => {
                    setScope(e.target.value);
                    setName(null);
                  }}
                >
                  <option value="">Все поездки</option>
                  {applied.plan.trips.map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <SetupBody summary={summary} note={layoutNote(jobs)} name={typed} onName={setName} />
          </>
        )}
        {/* prd 3.24.3.3: always mounted, so the start text is announced when it appears */}
        <span className="sr-only" aria-live="polite" data-testid="save-all-announce">
          {phase.kind === 'running'
            ? t(phase.target === 'zip' ? 'save.downloading' : 'save.preparing')
            : ''}
        </span>
        {phase.kind === 'running' && <ProgressBody phase={phase} />}
        {phase.kind !== 'setup' && phase.kind !== 'running' && <OutcomeBody phase={phase} />}
        {phase.kind !== 'setup' && phase.kind !== 'running' && partsRemain(phase) && (
          <p className="text-xs text-muted" data-testid="save-all-leave-hint">
            {t('save.part.leaveHint')}
          </p>
        )}
      </div>
    </Dialog>
  );
}

/**
 * «Сохранить все» dialog (prd 3.22.7.2): «{c} каруселей · {s} слайдов · ≈ {MB} МБ», the editable
 * trip name (prd 3.22.7.4, kept in the overrides when saving), the slide format (prd 3.22.3), the
 * layout note (ZIP wording) and privacy line; «Отмена», the primary «Скачать архив» and, when
 * `showDirectoryPicker` exists, the secondary «Сохранить в папку…» (prd 3.24.2.3). Then progress
 * with cancel and the outcome; a ZIP over 1 GiB is saved in parts at carousel boundaries (prd 3.22.7.5, flow of prd 3.17.2). Closing the dialog
 * stops a running save. Mounted only while open (lazy chunk with export-web).
 */
export function SaveAllDialog(props: SaveAllDialogProps) {
  const session = useApp((s) => s.session);
  const applied = useApp((s) => s.applied);
  if (session === null || applied === null) return null;
  return <SaveAllContent {...props} session={session} applied={applied} />;
}
