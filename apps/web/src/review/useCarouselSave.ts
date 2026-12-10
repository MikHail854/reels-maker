/**
 * Per-carousel «Сохранить» (prd 3.22.7.1). The target is chosen by capability when the button is
 * clicked (`carouselSaveTarget`):
 * - **share** (touch + Web Share with files) — two steps: the click renders the slides (the button
 *   shows «Готовим {i}/{k}»), then «Сохранить в Фото» calls `navigator.share({ files })` from its
 *   own click (a fresh user activation; rendering outlasts the first one). `AbortError` (sheet
 *   dismissed) is silent and keeps the files for another try; other failures → `E_EXPORT_FAILED`.
 *   The prepared files are released after sharing, when another save starts, and when the group
 *   is left (the hook's owner unmounts);
 * - **directory** — the picker opens from the click, then `<NN title>/01.jpg…` is written into a
 *   new sub-folder (prd 3.12.6);
 * - **zip** — `<NN title>.zip` is rendered and downloaded.
 * One save runs at a time; it can be cancelled (`E_CANCELLED`, silent unless files were already
 * written to a folder). Source files are only read (prd 3.12.5).
 */
import { AppError, isAppError } from '@trip-pack/core';
import { type ExportProgress, pickExportDirectory } from '@trip-pack/export-web';
import { useCallback, useEffect, useRef, useState } from 'react';

import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import {
  type CarouselSaveDestination,
  type CarouselSaveResult,
  runCarouselSaveJob,
} from '../export/exportJob';
import { reportRunError } from '../pipeline/errors';
import { saveCarouselJobs } from '../pipeline/exportWiring';
import {
  canShareFiles,
  carouselSaveTarget,
  readSaveCapabilities,
  type SaveCapabilities,
  type ShareNavigator,
} from './saveTarget';

/** Save state of one carousel row. */
export type RowSaveState =
  | { readonly kind: 'idle' }
  /** Rendering / writing; `progress` null until the first count arrives. */
  | { readonly kind: 'running'; readonly progress: ExportProgress | null }
  /** Share step 2: the slides are rendered, «Сохранить в Фото» shares them. */
  | { readonly kind: 'ready'; readonly fileCount: number }
  | { readonly kind: 'failed'; readonly error: AppError };

/** Replaceable dependencies (tests); defaults are the browser and the real save. */
export type CarouselSaveDeps = {
  readonly capabilities: () => SaveCapabilities;
  readonly pickDirectory: () => Promise<FileSystemDirectoryHandle>;
  readonly runJob: typeof runCarouselSaveJob;
  readonly navigator: ShareNavigator;
};

const DEFAULT_DEPS: CarouselSaveDeps = {
  capabilities: () => readSaveCapabilities(),
  pickDirectory: pickExportDirectory,
  runJob: runCarouselSaveJob,
  navigator: globalThis.navigator,
};

/** What the rows need from {@link useCarouselSave}. */
export type CarouselSave = {
  readonly stateOf: (key: string) => RowSaveState;
  /** A save is running (the other rows' buttons are disabled). */
  readonly busy: boolean;
  /** Starts saving carousel `key`; call it from the click (picker / share need the gesture). */
  readonly start: (key: string) => void;
  /** Share step 2 (prd 3.22.7.1); call it from the «Сохранить в Фото» click. */
  readonly share: () => void;
  readonly cancel: () => void;
  /** Outcome message for a toast (saved / partially written), or null. */
  readonly notice: string | null;
  readonly clearNotice: () => void;
};

type Active = { readonly key: string; readonly state: RowSaveState };

const IDLE: RowSaveState = { kind: 'idle' };

/** `E_EXPORT_FAILED` of a failed share (prd 3.22.11), `details.reason` = `share`. */
function shareFailed(cause?: unknown): AppError {
  return new AppError('E_EXPORT_FAILED', 'Sharing the slides failed', {
    details: { reason: 'share' },
    ...(cause === undefined ? {} : { cause }),
  });
}

/** Toast text of a finished save (share step 2 has its own). */
export function doneNotice(result: Exclude<CarouselSaveResult, { kind: 'files' }>): string {
  return result.kind === 'directory'
    ? t('save.row.done.directory', { name: result.folderName })
    : t('save.row.done.zip', { name: result.fileName });
}

/** Folder that keeps the partially written files of a cancelled / failed save, if any. */
function partialFolder(error: AppError): string | null {
  const name = error.details?.folderName;
  return typeof name === 'string' ? name : null;
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/** Per-carousel save of the rows of one review group (see the module comment). */
export function useCarouselSave(deps: Partial<CarouselSaveDeps> = {}): CarouselSave {
  const d: CarouselSaveDeps = { ...DEFAULT_DEPS, ...deps };
  const session = useApp((s) => s.session);
  const applied = useApp((s) => s.applied);
  const trackResource = useApp((s) => s.trackResource);
  const setExporting = useApp((s) => s.setExporting);
  const [active, setActive] = useState<Active | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  /** Rendered slides waiting for «Сохранить в Фото» (share step 2). */
  const files = useRef<ReadonlyArray<File> | null>(null);
  /** False once the group is left: a folder picker resolving later starts nothing. */
  const mounted = useRef(true);

  // Leaving the group (unmount) stops a running save and drops prepared files.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controller.current?.abort();
      files.current = null;
    };
  }, []);
  const clearNotice = useCallback(() => {
    setNotice(null);
  }, []);

  const fail = (key: string, error: unknown): void => {
    const appError = isAppError(error) ? error : reportRunError(error, 'carousel save');
    const folder = partialFolder(appError);
    if (appError.code === 'E_CANCELLED') {
      setActive(null);
      if (folder !== null) setNotice(t('save.partial', { name: folder }));
      return;
    }
    setActive({ key, state: { kind: 'failed', error: appError } });
  };

  const run = (key: string, destination: CarouselSaveDestination): void => {
    const job =
      session === null || applied === null
        ? undefined
        : saveCarouselJobs(session, applied.plan).find((j) => j.key === key);
    if (session === null || applied === null || job === undefined) {
      setActive(null);
      return;
    }
    const own = new AbortController();
    controller.current = own;
    setExporting(true);
    setActive({ key, state: { kind: 'running', progress: null } });
    d.runJob({
      session,
      applied,
      job,
      destination,
      signal: own.signal,
      onProgress: (progress) => {
        if (!own.signal.aborted) setActive({ key, state: { kind: 'running', progress } });
      },
      trackResource,
    })
      .then((result) => {
        if (result.kind === 'files') {
          files.current = result.files;
          setActive({ key, state: { kind: 'ready', fileCount: result.files.length } });
          return;
        }
        setActive(null);
        setNotice(doneNotice(result));
      })
      .catch((error: unknown) => {
        fail(key, error);
      })
      .finally(() => {
        if (controller.current !== own) return;
        controller.current = null;
        setExporting(false);
      });
  };

  const start = (key: string): void => {
    // One save at a time (a pending folder picker counts as running).
    if (controller.current !== null || active?.state.kind === 'running') return;
    files.current = null; // prepared slides of another carousel are dropped
    setNotice(null);
    const target = carouselSaveTarget(d.capabilities());
    if (target !== 'directory') {
      run(key, { kind: target });
      return;
    }
    setActive({ key, state: { kind: 'running', progress: null } });
    // The picker needs the user gesture: called synchronously from the click.
    d.pickDirectory().then(
      (directory) => {
        if (mounted.current) run(key, { kind: 'directory', directory });
      },
      (error: unknown) => {
        if (mounted.current) fail(key, error); // a dismissed picker is E_CANCELLED → back to idle
      },
    );
  };

  const share = (): void => {
    const held = files.current;
    if (active?.state.kind !== 'ready' || held === null) return;
    const { key } = active;
    if (!canShareFiles(d.navigator, held) || typeof d.navigator.share !== 'function') {
      files.current = null;
      fail(key, shareFailed());
      return;
    }
    d.navigator.share({ files: [...held] }).then(
      () => {
        files.current = null; // prd 3.22.7.1: released after sharing
        setActive(null);
        setNotice(t('save.row.done.share'));
      },
      (error: unknown) => {
        if (isAbort(error)) return; // prd 3.22.7.1: silent; the files stay for another try
        files.current = null;
        fail(key, shareFailed(error));
      },
    );
  };

  return {
    stateOf: (key) => (active?.key === key ? active.state : IDLE),
    busy: active?.state.kind === 'running',
    start,
    share,
    cancel: () => {
      controller.current?.abort();
    },
    notice,
    clearNotice,
  };
}
