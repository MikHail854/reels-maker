/**
 * Run state of «Сохранить все» (prd 3.22.7.2–3.22.7.5, prd 3.24.2.3): setup → running (progress,
 * cancel) → done / cancelled / failed. The target is the clicked button: «Скачать архив» (ZIP) or
 * «Сохранить в папку…» (folder picker). A ZIP whose estimate exceeds 1 GiB is split into parts
 * at carousel boundaries and saved with the on-demand flow of prd 3.17.2: part 1 downloads at once; each next
 * part is built by «Подготовить часть {k}» and downloaded by «Скачать часть {k}» (a fresh click —
 * a build outlasts the first click's user activation). Closing the dialog (unmount) stops a
 * running save and drops a built, not downloaded part.
 */
import { type AppError, type AppliedPlan, isAppError } from '@trip-pack/core';
import { type CarouselJob, type ExportProgress, pickExportDirectory } from '@trip-pack/export-web';
import { useEffect, useRef, useState } from 'react';

import { useApp } from '../app/store';
import {
  type ExportDestination,
  type ExportJobResult,
  type NextPartInput,
  type NextZipPartJob,
  type PreparedZipPart,
  runExportJob,
} from '../export/exportJob';
import { reportRunError } from '../pipeline/errors';
import type { TripSession } from '../pipeline/session';
import type { SaveAllTarget } from './saveTarget';

/** A ZIP part that can be (re)built by a click «Подготовить часть {k}» (prd 3.17.2). */
export type PendingPart = {
  /** 1-based number of the part `run` builds. */
  readonly index: number;
  readonly partCount: number;
  readonly run: NextZipPartJob;
};

/** Part being built: shown as «Часть {k} из {n}» in the progress of a split ZIP. */
export type RunningPart = { readonly index: number; readonly partCount: number } | null;

/** Phase of the save-all dialog. */
export type SaveAllPhase =
  | { readonly kind: 'setup' }
  | {
      readonly kind: 'running';
      /** ZIP download or folder: picks the progress wording (prd 3.24.3.2). */
      readonly target: SaveAllTarget;
      readonly progress: ExportProgress | null;
      readonly part: RunningPart;
    }
  | { readonly kind: 'done'; readonly result: ExportJobResult }
  /** A ZIP part is built and waits for «Скачать часть {k}» (prd 3.17.2: fresh user gesture). */
  | { readonly kind: 'ready'; readonly prepared: PreparedZipPart }
  | {
      readonly kind: 'cancelled';
      readonly folderName: string | null;
      /** The stopped ZIP part: earlier parts stay downloaded (prd 3.17.2). */
      readonly resume: PendingPart | null;
    }
  | {
      readonly kind: 'failed';
      readonly error: AppError;
      readonly folderName: string | null;
      readonly resume: PendingPart | null;
    };

/** Phases after a run (the outcome view). */
export type OutcomePhase = Extract<
  SaveAllPhase,
  { kind: 'done' | 'ready' | 'cancelled' | 'failed' }
>;

/** Replaceable dependencies (tests); defaults are the real save. */
export type SaveAllDeps = {
  readonly pickDirectory: () => Promise<FileSystemDirectoryHandle>;
  readonly runJob: typeof runExportJob;
};

const DEFAULT_DEPS: SaveAllDeps = { pickDirectory: pickExportDirectory, runJob: runExportJob };

/** Inputs of {@link useSaveAll}. */
export type SaveAllInput = {
  readonly session: TripSession;
  readonly applied: AppliedPlan;
  /** Carousels to save in publication order (`saveCarouselJobs`). */
  readonly carousels: ReadonlyArray<CarouselJob>;
  /**
   * ZIP parts the save will build (`exportSummary`); > 1 shows «Часть 1 из {n}» from the first
   * part on (prd 3.17.2). Default 1.
   */
  readonly zipParts?: number;
  readonly deps?: Partial<SaveAllDeps>;
};

/** What the dialog needs from {@link useSaveAll}. */
export type SaveAll = {
  readonly phase: SaveAllPhase;
  /**
   * Starts saving under `tripName` to `target` (the clicked button, prd 3.24.2.3); call it from
   * the click (the folder picker needs it). `onBegin` runs once the save really starts: at once
   * for a ZIP, after the folder was picked for a folder (not when the picker is dismissed or the
   * dialog closed meanwhile).
   */
  readonly start: (tripName: string, target: SaveAllTarget, onBegin?: () => void) => void;
  /** Builds a ZIP part (the next one, or the stopped one again). */
  readonly runPart: (part: PendingPart) => void;
  /** Starts the download of a built part; call it from the click (user gesture). */
  readonly download: (prepared: PreparedZipPart) => void;
  readonly cancel: () => void;
  /** Back to the setup («Сохранить ещё раз» / «Попробовать снова»). */
  readonly again: () => void;
};

function folderOf(error: AppError): string | null {
  const name = error.details?.folderName;
  return typeof name === 'string' ? name : null;
}

/** Outcome phase of a failed / cancelled save, ZIP part or folder pick. */
export function failurePhase(error: unknown, resume: PendingPart | null = null): OutcomePhase {
  const appError = isAppError(error) ? error : reportRunError(error, 'save all');
  const folderName = folderOf(appError);
  if (appError.code === 'E_CANCELLED') return { kind: 'cancelled', folderName, resume };
  return { kind: 'failed', error: appError, folderName, resume };
}

/** The next ZIP part of a finished run, if any (prd 3.17.2). */
export function pendingPart(result: ExportJobResult): PendingPart | null {
  if (result.kind !== 'zip' || result.nextPart === null) return null;
  const { index, partCount } = result.part;
  return { index: index + 1, partCount, run: result.nextPart };
}

/** Whether parts of a split ZIP are still to be saved (prd 3.17.2). */
export function partsRemain(phase: OutcomePhase): boolean {
  if (phase.kind === 'ready') return true;
  if (phase.kind === 'done') return pendingPart(phase.result) !== null;
  return phase.resume !== null;
}

/** Save-all run (see the module comment). */
export function useSaveAll(input: SaveAllInput): SaveAll {
  const { session, applied, carousels, zipParts = 1 } = input;
  const d: SaveAllDeps = { ...DEFAULT_DEPS, ...input.deps };
  const trackResource = useApp((s) => s.trackResource);
  const setExporting = useApp((s) => s.setExporting);
  const [phase, setPhase] = useState<SaveAllPhase>({ kind: 'setup' });
  const controller = useRef<AbortController | null>(null);

  /** False once the dialog closed: a folder picker resolving later starts nothing. */
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controller.current?.abort();
    };
  }, []);

  // A built, not downloaded ZIP part is dropped when the dialog closes (prd 3.17.2).
  useEffect(() => {
    if (phase.kind !== 'ready') return undefined;
    const { prepared } = phase;
    return () => {
      prepared.release();
    };
  }, [phase]);

  /** Runs one job (a whole save, or one ZIP part = `resume` on failure). */
  const launch = (
    work: (job: NextPartInput) => Promise<SaveAllPhase>,
    target: SaveAllTarget,
    part: RunningPart,
    resume: PendingPart | null,
  ): void => {
    const own = new AbortController();
    controller.current = own;
    setExporting(true);
    setPhase({ kind: 'running', target, progress: null, part });
    work({
      signal: own.signal,
      onProgress: (progress) => {
        if (!own.signal.aborted) setPhase({ kind: 'running', target, progress, part });
      },
      trackResource,
    })
      .then(setPhase)
      .catch((error: unknown) => {
        setPhase(failurePhase(error, resume));
      })
      .finally(() => {
        if (controller.current !== own) return; // a newer run owns the flag
        controller.current = null;
        setExporting(false);
      });
  };

  const run = (tripName: string, destination: ExportDestination): void => {
    launch(
      (job) =>
        d
          .runJob({ session, applied, carousels, tripName, destination, ...job })
          .then((result): SaveAllPhase => ({ kind: 'done', result })),
      destination.kind,
      destination.kind === 'zip' && zipParts > 1 ? { index: 1, partCount: zipParts } : null,
      null,
    );
  };

  const start = (tripName: string, target: SaveAllTarget, onBegin?: () => void): void => {
    if (phase.kind === 'running') return;
    if (target === 'zip') {
      onBegin?.();
      run(tripName, { kind: 'zip' });
      return;
    }
    // The picker needs the user gesture: called synchronously from the click (T15 note).
    d.pickDirectory().then(
      (directory) => {
        if (!mounted.current) return;
        onBegin?.();
        run(tripName, { kind: 'directory', directory });
      },
      (error: unknown) => {
        if (!mounted.current) return;
        const next = failurePhase(error);
        setPhase(next.kind === 'cancelled' ? { kind: 'setup' } : next); // picker dismissed
      },
    );
  };

  return {
    phase,
    start,
    runPart: (pending) => {
      launch(
        (job) => pending.run(job).then((prepared): SaveAllPhase => ({ kind: 'ready', prepared })),
        'zip',
        { index: pending.index, partCount: pending.partCount },
        pending,
      );
    },
    download: (prepared) => {
      try {
        setPhase({ kind: 'done', result: prepared.download() });
      } catch (error) {
        setPhase(failurePhase(error));
      }
    },
    cancel: () => {
      controller.current?.abort();
    },
    again: () => {
      setPhase({ kind: 'setup' });
    },
  };
}
