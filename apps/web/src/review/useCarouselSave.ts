/**
 * Per-carousel «Сохранить» (prd 3.22.7.1, prd 3.24.2). The target is chosen by capability when the
 * button is clicked (`carouselSaveTarget`):
 * - **share** (touch + Web Share with files) — two steps: the click renders the slides (the row
 *   shows «Готовим {i} из {k}»), then «Сохранить в Фото» calls `navigator.share({ files })` from its
 *   own click (a fresh user activation; rendering outlasts the first one). `AbortError` (sheet
 *   dismissed) is silent and keeps the files for another try; other failures → `E_EXPORT_FAILED`.
 *   The prepared files are released after sharing, when another save starts, and when the group
 *   is left (the hook's owner unmounts);
 * - **zip** (everything else) — `<NN title>.zip` is rendered («Скачивание… {i} из {k}») and handed
 *   to the browser download at once. The build outlasts the click's user activation, so the
 *   browser may block that download: the blob is kept for 60 s (`REDOWNLOAD_TTL_MS`) behind
 *   «Скачать снова» and released after it, on the next save, when the group is left, or on reset
 *   (`trackResource`).
 * One save runs at a time; it can be cancelled (`E_CANCELLED`, silent). Source files are only read
 * (prd 3.12.5).
 */
import { AppError, isAppError } from '@trip-pack/core';
import type { ExportProgress } from '@trip-pack/export-web';
import { useCallback, useEffect, useRef, useState } from 'react';

import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { type HeldDownload, holdDownload } from '../export/download';
import { type CarouselSaveResult, runCarouselSaveJob } from '../export/exportJob';
import { reportRunError } from '../pipeline/errors';
import { saveCarouselJobs } from '../pipeline/exportWiring';
import {
  canShareFiles,
  type CarouselSaveTarget,
  carouselSaveTarget,
  readSaveCapabilities,
  type SaveCapabilities,
  type ShareNavigator,
} from './saveTarget';

/** Save state of one carousel row. */
export type RowSaveState =
  | { readonly kind: 'idle' }
  /** Rendering; `progress` null until the first count arrives (prd 3.24.3.1). */
  | {
      readonly kind: 'running';
      readonly target: CarouselSaveTarget;
      readonly progress: ExportProgress | null;
    }
  /** Share step 2: the slides are rendered, «Сохранить в Фото» shares them. */
  | { readonly kind: 'ready'; readonly fileCount: number }
  /** The ZIP download was started; «Скачать снова» while the blob is held (prd 3.24.2.2). */
  | { readonly kind: 'downloaded'; readonly fileName: string }
  | { readonly kind: 'failed'; readonly error: AppError };

/** Replaceable dependencies (tests); defaults are the browser and the real save. */
export type CarouselSaveDeps = {
  readonly capabilities: () => SaveCapabilities;
  readonly runJob: typeof runCarouselSaveJob;
  readonly navigator: ShareNavigator;
  /** Keeps a built ZIP for its (re)download (prd 3.24.2.2). */
  readonly hold: typeof holdDownload;
};

const DEFAULT_DEPS: CarouselSaveDeps = {
  capabilities: () => readSaveCapabilities(),
  runJob: runCarouselSaveJob,
  navigator: globalThis.navigator,
  hold: holdDownload,
};

/** What the rows need from {@link useCarouselSave}. */
export type CarouselSave = {
  readonly stateOf: (key: string) => RowSaveState;
  /** A save is running in any group (the other rows' buttons are disabled). */
  readonly busy: boolean;
  /** Starts saving carousel `key`; call it from the click. */
  readonly start: (key: string) => void;
  /** Share step 2 (prd 3.22.7.1); call it from the «Сохранить в Фото» click. */
  readonly share: () => void;
  /** «Скачать снова» (prd 3.24.2.2): starts the download of the held ZIP again. */
  readonly downloadAgain: () => void;
  readonly cancel: () => void;
  /** Outcome message for a toast, or null. */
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
  /** Several groups are mounted in the «all» view: their saves share this flag. */
  const exporting = useApp((s) => s.exporting);
  const [active, setActive] = useState<Active | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  /** Rendered slides waiting for «Сохранить в Фото» (share step 2). */
  const files = useRef<ReadonlyArray<File> | null>(null);
  /** The downloaded ZIP kept for «Скачать снова» (prd 3.24.2.2). */
  const held = useRef<HeldDownload | null>(null);
  /** False once the group is left: a released download changes no state. */
  const mounted = useRef(true);

  // Leaving the group (unmount) stops a running save and drops prepared files and the held ZIP.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controller.current?.abort();
      files.current = null;
      held.current?.release();
    };
  }, []);
  // prd 3.24.2.2: a save started elsewhere (another group, «Сохранить все») is the «next save» too.
  useEffect(() => {
    if (!exporting || controller.current !== null) return; // no save, or our own
    files.current = null;
    held.current?.release();
    setActive((cur) => (cur?.state.kind === 'ready' ? null : cur));
  }, [exporting]);
  const clearNotice = useCallback(() => {
    setNotice(null);
  }, []);

  const fail = (key: string, error: unknown): void => {
    const appError = isAppError(error) ? error : reportRunError(error, 'carousel save');
    if (appError.code === 'E_CANCELLED') {
      setActive(null);
      return;
    }
    setActive({ key, state: { kind: 'failed', error: appError } });
  };

  /** Starts the download of a built ZIP and keeps it for «Скачать снова» (prd 3.24.2.2). */
  const deliverZip = (key: string, zip: Extract<CarouselSaveResult, { kind: 'zip' }>): void => {
    let untrack: () => void = () => undefined;
    const kept = d.hold(zip.blob, zip.fileName, {
      onReleased: () => {
        untrack();
        if (held.current !== kept) return;
        held.current = null;
        if (!mounted.current) return;
        setActive((cur) => (cur?.key === key && cur.state.kind === 'downloaded' ? null : cur));
      },
    });
    held.current = kept;
    untrack = trackResource(kept.release); // a reset releases it (prd 3.13)
    kept.download();
    setActive({ key, state: { kind: 'downloaded', fileName: zip.fileName } });
    setNotice(t('save.row.done.zip', { name: zip.fileName }));
  };

  const start = (key: string): void => {
    if (controller.current !== null || exporting) return; // one save at a time, in any group
    const job =
      session === null || applied === null
        ? undefined
        : saveCarouselJobs(session, applied.plan).find((j) => j.key === key);
    if (session === null || applied === null || job === undefined) return;
    files.current = null; // prepared slides of another carousel are dropped
    held.current?.release(); // prd 3.24.2.2: released on the next save
    setNotice(null);
    const target = carouselSaveTarget(d.capabilities());
    const own = new AbortController();
    controller.current = own;
    setExporting(true);
    setActive({ key, state: { kind: 'running', target, progress: null } });
    d.runJob({
      session,
      applied,
      job,
      destination: { kind: target },
      signal: own.signal,
      onProgress: (progress) => {
        if (!own.signal.aborted) setActive({ key, state: { kind: 'running', target, progress } });
      },
      trackResource,
    })
      .then((result) => {
        // Cancelled while the ZIP was finalising (or the group was left): nothing is delivered.
        if (own.signal.aborted || !mounted.current) {
          if (mounted.current) setActive(null);
          return;
        }
        if (result.kind === 'zip') {
          deliverZip(key, result);
          return;
        }
        files.current = result.files;
        setActive({ key, state: { kind: 'ready', fileCount: result.files.length } });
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

  const share = (): void => {
    const prepared = files.current;
    if (active?.state.kind !== 'ready' || prepared === null) return;
    const { key } = active;
    if (!canShareFiles(d.navigator, prepared) || typeof d.navigator.share !== 'function') {
      files.current = null;
      fail(key, shareFailed());
      return;
    }
    d.navigator.share({ files: [...prepared] }).then(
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
    busy: exporting || active?.state.kind === 'running',
    start,
    share,
    downloadAgain: () => {
      held.current?.download();
    },
    cancel: () => {
      controller.current?.abort();
    },
    notice,
    clearNotice,
  };
}
