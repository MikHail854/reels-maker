/**
 * «Сохранить все» dialog (prd 3.22.7.2–3.22.7.5, prd 3.24.2.3): summary line, trip name
 * (prd 3.22.7.4), the primary «Скачать архив» and the secondary «Сохранить в папку…» only with the
 * folder API, the run with the trip name and the carousels in publication
 * order, and the split-ZIP part flow of prd 3.17.2. The save itself is replaced (`deps.runJob`).
 */
import {
  AppError,
  type AppliedPlan,
  EMPTY_PLAN_OVERRIDES,
  type Place,
  type PlanOverrides,
} from '@trip-pack/core';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { t } from '../src/app/i18n/ru';
import { appStore } from '../src/app/store';
import type {
  ExportJobInput,
  ExportJobResult,
  NextZipPartJob,
  PreparedZipPart,
} from '../src/export/exportJob';
import type { TripSession } from '../src/pipeline/session';
import { SaveAllButton } from '../src/review/SaveAllButton';
import { SaveAllDialog } from '../src/review/SaveAllDialog';
import { progressText } from '../src/review/saveAllText';
import { type SaveAllDeps, useSaveAll } from '../src/review/useSaveAll';
import { may, planOf } from '../src/review/testPlan';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const initial = appStore.getState();
let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  host?.remove();
  root = null;
  host = null;
  appStore.setState(initial, true);
});

const TURKEY: Place = { name: 'Анталья', country: 'Турция' };

/** Two chapters in May (3 + 2 slides) and a 2-slide summary; `a` excluded when asked. */
function seed(overrides: PlanOverrides = EMPTY_PLAN_OVERRIDES, skip: string[] = []) {
  const plan = planOf(
    [
      { id: 'a', dateFrom: may(1, 9), place: TURKEY },
      { id: 'b', dateFrom: may(2, 9), place: TURKEY, slides: ['b-1', 'b-2'] },
    ],
    ['a-1', 'b-1'],
  );
  const applied: AppliedPlan = { plan, skipCarousels: skip };
  const session = {
    items: [],
    offsetResolver: () => 0,
    overrides,
    ingest: { files: new Map() },
  } as unknown as TripSession;
  const setOverrides = vi.fn<(u: (o: PlanOverrides) => PlanOverrides) => void>();
  appStore.setState({ session, applied, plan, overrides, setOverrides });
  return { setOverrides };
}

function mount(deps: Partial<SaveAllDeps> & { directory?: boolean }) {
  const onClose = vi.fn<() => void>();
  const el = document.createElement('div');
  document.body.append(el);
  host = el;
  const r = createRoot(el);
  root = r;
  act(() => {
    r.render(createElement(SaveAllDialog, { onClose, deps }));
  });
  return { onClose };
}

function q(testId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

function click(testId: string): void {
  const el = q(testId);
  if (el === null) throw new Error(`no ${testId}`);
  act(() => {
    el.click();
  });
}

function typeName(value: string): void {
  const input = q('save-all-name') as HTMLInputElement;
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  act(() => {
    descriptor?.set?.call(input, value); // React tracks the native setter
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** A rejected promise already marked as handled (the code under test handles it later). */
function rejected<T>(error: Error): Promise<T> {
  const promise = Promise.reject<T>(error);
  promise.catch(() => undefined);
  return promise;
}

const nextPart: NextZipPartJob = () => rejected(new Error('not called'));

function zipResult(index: number, partCount: number, next: NextZipPartJob | null): ExportJobResult {
  return {
    kind: 'zip',
    part: { index, partCount, fileName: `Trip — часть ${String(index)}.zip`, fileCount: 10 },
    totalFiles: 10 * index,
    nextPart: next,
  };
}

/** Starts the save with `result` and waits for the outcome. */
async function startWith(result: Promise<ExportJobResult>) {
  const runJob = vi.fn<(input: ExportJobInput) => Promise<ExportJobResult>>(() => result);
  mount({ runJob, directory: false });
  click('save-all-start');
  await act(async () => {
    await result.catch(() => undefined);
  });
  return { runJob };
}

describe('SaveAllDialog setup', () => {
  // prd 3.22.7.2: «{c} каруселей · {s} слайдов · ≈ {MB} МБ»
  it('shows the carousel and slide counts and the estimate when it opens', () => {
    seed();

    mount({ directory: false });

    expect(q('save-all-summary')?.textContent).toBe('3 карусели · 7 слайдов · ≈ 10 МБ');
    expect(q('save-all-privacy')?.textContent).toBe(t('save.all.privacy'));
  });

  // prd 3.22.7.4: default `{place}, {month}`
  it('fills the trip name with the default name when nothing is stored', () => {
    seed();

    mount({ directory: false });

    expect((q('save-all-name') as HTMLInputElement).value).toMatch(/^Турция, май/);
  });

  it('fills the trip name with the stored name when the user renamed the trip', () => {
    seed({ ...EMPTY_PLAN_OVERRIDES, tripName: 'Анталья с друзьями' });

    mount({ directory: false });

    expect((q('save-all-name') as HTMLInputElement).value).toBe('Анталья с друзьями');
  });

  // prd 3.24.2.3: «Скачать архив» is primary everywhere, «Сохранить в папку…» only with the API
  it('offers «Сохранить в папку…» besides «Скачать архив» when a folder can be picked', () => {
    seed();

    mount({ directory: true });

    expect(q('save-all-start')?.textContent).toBe(t('save.all.zip'));
    expect(q('save-all-folder')?.textContent).toBe(t('save.all.folder'));
  });

  it('offers only «Скачать архив» when no folder can be picked', () => {
    seed();

    mount({ directory: false });

    expect(q('save-all-start')?.textContent).toBe(t('save.all.zip'));
    expect(q('save-all-folder')).toBeNull();
  });

  // prd 3.22.7.3, prd 3.24.2.3: the layout note names the first folders in the ZIP wording
  it('names the first folders of the archive in the layout note', () => {
    seed();

    mount({ directory: true });

    expect(document.body.textContent).toContain('В архиве будет по папке на каждую карусель');
    expect(document.body.textContent).toContain('«00 Итоги поездки»');
  });

  // prd 3.22.6.8: carousels excluded from saving are left out
  it('disables the start when every carousel is excluded from saving', () => {
    seed(
      {
        ...EMPTY_PLAN_OVERRIDES,
        carousels: {
          summary: { excludedFromExport: true },
          a: { excludedFromExport: true },
          b: { excludedFromExport: true },
        },
      },
      ['summary', 'a', 'b'],
    );

    mount({ directory: true });

    expect((q('save-all-start') as HTMLButtonElement).disabled).toBe(true);
    expect((q('save-all-folder') as HTMLButtonElement).disabled).toBe(true);
    expect(q('save-all-nothing')?.textContent).toBe(t('save.all.nothing'));
  });
});

describe('SaveAllDialog run', () => {
  // prd 3.22.7.3, 3.22.7.4: the typed name names the trip folder and is kept in the overrides
  it('saves under the typed name and stores it when the user renamed the trip', async () => {
    const { setOverrides } = seed();
    const result = Promise.resolve(zipResult(1, 1, null));
    const runJob = vi.fn<(input: ExportJobInput) => Promise<ExportJobResult>>(() => result);
    mount({ runJob, directory: false });
    typeName('  Анталья ');

    click('save-all-start');
    await act(async () => {
      await result;
    });

    const input = runJob.mock.calls[0]?.[0];
    expect(input?.tripName).toBe('Анталья');
    expect(input?.destination).toEqual({ kind: 'zip' });
    expect(input?.carousels.map((c) => c.folder)).toEqual([
      '00 Итоги поездки',
      '01 Анталья',
      '02 Анталья',
    ]);
    const update = setOverrides.mock.calls[0]?.[0];
    expect(update?.(EMPTY_PLAN_OVERRIDES).tripName).toBe('Анталья');
  });

  // prd 3.22.7.4: a blank name falls back to the default and stores nothing
  it('saves under the default name and stores no name when the field is blank', async () => {
    const { setOverrides } = seed({ ...EMPTY_PLAN_OVERRIDES, tripName: 'Анталья' });
    const result = Promise.resolve(zipResult(1, 1, null));
    const runJob = vi.fn<(input: ExportJobInput) => Promise<ExportJobResult>>(() => result);
    mount({ runJob, directory: false });
    typeName('   ');

    click('save-all-start');
    await act(async () => {
      await result;
    });

    expect(runJob.mock.calls[0]?.[0].tripName).toMatch(/^Турция, май/);
    const update = setOverrides.mock.calls[0]?.[0];
    const stored = { ...EMPTY_PLAN_OVERRIDES, tripName: 'Анталья' };
    expect(update !== undefined && 'tripName' in update(stored)).toBe(false);
    expect(update !== undefined && 'tripName' in update(EMPTY_PLAN_OVERRIDES)).toBe(false);
  });

  it('writes into the picked folder when «Сохранить в папку…» is clicked', async () => {
    seed();
    const directory = { name: 'Downloads' } as FileSystemDirectoryHandle;
    const picked = Promise.resolve(directory);
    const done: ExportJobResult = { kind: 'directory', folderName: 'Турция, май', fileCount: 7 };
    const runJob = vi.fn<(input: ExportJobInput) => Promise<ExportJobResult>>(() =>
      Promise.resolve(done),
    );
    mount({ runJob, pickDirectory: () => picked, directory: true });

    click('save-all-folder');
    await act(async () => {
      await picked;
    });

    expect(runJob.mock.calls[0]?.[0].destination).toEqual({ kind: 'directory', directory });
    expect(q('save-all-done')?.textContent).toContain(
      t('save.done.directory', { name: 'Турция, май', n: 7 }),
    );
  });

  // prd 3.24.2.3: the save-all target is chosen by the clicked button
  it('downloads a ZIP when «Скачать архив» is clicked even if a folder can be picked', async () => {
    seed();
    const pickDirectory = vi.fn<() => Promise<FileSystemDirectoryHandle>>();
    const result = Promise.resolve(zipResult(1, 1, null));
    const runJob = vi.fn<(input: ExportJobInput) => Promise<ExportJobResult>>(() => result);
    mount({ runJob, pickDirectory, directory: true });

    click('save-all-start');
    await act(async () => {
      await result;
    });

    expect(runJob.mock.calls[0]?.[0].destination).toEqual({ kind: 'zip' });
    expect(pickDirectory).not.toHaveBeenCalled();
  });

  it('returns to the setup when the folder picker is dismissed', async () => {
    seed();
    const dismissed = rejected<FileSystemDirectoryHandle>(
      new AppError('E_CANCELLED', 'picker dismissed'),
    );
    const runJob = vi.fn<(input: ExportJobInput) => Promise<ExportJobResult>>();
    mount({ runJob, pickDirectory: () => dismissed, directory: true });

    click('save-all-folder');
    await act(async () => {
      await dismissed.catch(() => undefined);
    });

    expect(q('save-all-body')?.dataset['phase']).toBe('setup');
    expect(runJob).not.toHaveBeenCalled();
  });

  // prd 3.22.7.4: the typed name is kept only when the save starts
  it('stores no trip name when the folder picker is dismissed', async () => {
    const { setOverrides } = seed();
    const dismissed = rejected<FileSystemDirectoryHandle>(
      new AppError('E_CANCELLED', 'picker dismissed'),
    );
    mount({ pickDirectory: () => dismissed, directory: true });
    typeName('Анталья');

    click('save-all-folder');
    await act(async () => {
      await dismissed.catch(() => undefined);
    });

    expect(setOverrides).not.toHaveBeenCalled();
  });

  it('starts no save when the folder is picked after the dialog was closed', async () => {
    const { setOverrides } = seed();
    let pick: (directory: FileSystemDirectoryHandle) => void = () => undefined;
    const picked = new Promise<FileSystemDirectoryHandle>((resolve) => {
      pick = resolve;
    });
    const runJob = vi.fn<(input: ExportJobInput) => Promise<ExportJobResult>>();
    mount({ runJob, pickDirectory: () => picked, directory: true });
    click('save-all-folder');
    act(() => {
      root?.unmount();
    });
    root = null;

    pick({ name: 'Downloads' } as FileSystemDirectoryHandle);
    await act(async () => {
      await picked;
    });

    expect(runJob).not.toHaveBeenCalled();
    expect(setOverrides).not.toHaveBeenCalled();
    expect(appStore.getState().exporting).toBe(false);
  });

  // prd 3.22.11: E_EXPORT_FAILED is shown, the user can try again
  it('shows the error and «Попробовать снова» when the save fails', async () => {
    seed();
    const error = new AppError('E_EXPORT_FAILED', 'x', { details: { reason: 'quota' } });

    await startWith(rejected(error));

    expect(q('save-all-body')?.dataset['phase']).toBe('failed');
    expect(q('save-all-again')?.textContent).toBe(t('save.retry'));
  });

  it('names the archive when the ZIP is one part', async () => {
    seed();

    await startWith(Promise.resolve(zipResult(1, 1, null)));

    expect(q('save-all-done')?.textContent).toContain(
      t('save.done.zip', { name: 'Trip — часть 1.zip', n: 10 }),
    );
    expect(q('save-all-leave-hint')).toBeNull();
  });
});

describe('SaveAllDialog ZIP parts', () => {
  // prd 3.22.7.5, 3.17.2: «Часть {k} скачана», then «Подготовить часть {k+1}»
  it('offers to prepare the next part when a part of a split ZIP is downloaded', async () => {
    seed();

    await startWith(Promise.resolve(zipResult(1, 3, nextPart)));

    expect(q('save-all-part-done')?.textContent).toContain(t('save.part.done', { k: 1 }));
    expect(q('save-all-next-part')?.textContent).toBe(t('save.part.prepare', { k: 2 }));
    expect(q('save-all-leave-hint')?.textContent).toBe(t('save.part.leaveHint'));
  });

  // prd 3.17.2: «Скачать часть {k}» under a fresh click once the part is built
  it('offers the download of a built part when it is ready', async () => {
    seed();
    const download = vi.fn(() => zipResult(2, 3, null));
    const prepared: PreparedZipPart = {
      part: { index: 2, partCount: 3, fileName: 'Trip — часть 2.zip', fileCount: 10 },
      download,
      release: () => undefined,
    };
    const built = Promise.resolve(prepared);
    await startWith(Promise.resolve(zipResult(1, 3, () => built)));

    click('save-all-next-part');
    await act(async () => {
      await built;
    });

    expect(q('save-all-download-part')?.textContent).toBe(t('save.part.download', { k: 2 }));
    click('save-all-download-part');
    expect(download).toHaveBeenCalledOnce();
  });

  // prd 3.17.2: a cancelled part can be built again, earlier parts stay downloaded
  it('offers the stopped part again when a part was cancelled', async () => {
    seed();
    const stopped = rejected<PreparedZipPart>(new AppError('E_CANCELLED', 'cancelled'));
    const run = vi.fn<NextZipPartJob>(() => stopped);
    await startWith(Promise.resolve(zipResult(1, 3, run)));

    click('save-all-next-part');
    await act(async () => {
      await stopped.catch(() => undefined);
    });

    expect(q('save-all-cancelled')).not.toBeNull();
    expect(q('save-all-next-part')?.textContent).toBe(t('save.part.prepare', { k: 2 }));
  });

  it('shows the part and file counts when the last part is downloaded', async () => {
    seed();

    await startWith(Promise.resolve(zipResult(3, 3, null)));

    expect(q('save-all-done')?.textContent).toContain(t('save.done.parts', { n: 3, m: 30 }));
    expect(q('save-all-next-part')).toBeNull();
  });
});

/** A save that runs until its signal is aborted, then rejects with `E_CANCELLED` (as export-web). */
function abortableJob() {
  const signals: AbortSignal[] = [];
  const runJob = vi.fn<(input: ExportJobInput) => Promise<ExportJobResult>>(
    (input) =>
      new Promise((_resolve, reject) => {
        signals.push(input.signal);
        input.signal.addEventListener('abort', () => {
          reject(new AppError('E_CANCELLED', 'cancelled'));
        });
      }),
  );
  return { runJob, signals };
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

describe('SaveAllDialog cancel', () => {
  // prd 3.12.3: the outcome (and a partial folder) is always shown, so no silent close mid-save
  it('stays open without a close button while the save runs when Esc is pressed', () => {
    seed();
    const { runJob } = abortableJob();
    const { onClose } = mount({ runJob, directory: false });
    click('save-all-start');
    const dialog = q('save-all-dialog');

    act(() => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    expect(onClose).not.toHaveBeenCalled();
    expect(dialog?.querySelector(`[aria-label="${t('dialog.close')}"]`)).toBeNull();
    expect(q('save-all-body')?.dataset['phase']).toBe('running');
  });

  it('closes on Esc again when the save was cancelled', async () => {
    seed();
    const { runJob } = abortableJob();
    const { onClose } = mount({ runJob, directory: false });
    click('save-all-start');
    click('save-all-cancel');
    await flush();

    act(() => {
      q('save-all-dialog')?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // prd 3.12.3: «Отменить» stops the running save
  it('aborts the running save and shows «Сохранение отменено» when «Отменить» is clicked', async () => {
    seed();
    const { runJob, signals } = abortableJob();
    mount({ runJob, directory: false });
    click('save-all-start');
    expect(q('save-all-body')?.dataset['phase']).toBe('running');

    click('save-all-cancel');
    await flush();

    expect(signals[0]?.aborted).toBe(true);
    expect(q('save-all-body')?.dataset['phase']).toBe('cancelled');
    expect(q('save-all-cancelled')?.textContent).toBe(t('save.cancelled'));
    expect(appStore.getState().exporting).toBe(false);
  });

  it('aborts the running save and clears the saving flag when the dialog is closed', async () => {
    seed();
    const { runJob, signals } = abortableJob();
    mount({ runJob, directory: false });
    click('save-all-start');
    expect(appStore.getState().exporting).toBe(true);

    act(() => {
      root?.unmount();
    });
    root = null;
    await flush();

    expect(signals[0]?.aborted).toBe(true);
    expect(appStore.getState().exporting).toBe(false);
  });
});

/** Renders `useSaveAll` alone (the dialog cannot be made to plan > 1 part without 1 GiB of slides). */
function SaveAllProbe({ runJob, zipParts }: { runJob: SaveAllDeps['runJob']; zipParts: number }) {
  const state = appStore.getState();
  const save = useSaveAll({
    session: state.session as TripSession,
    applied: state.applied as AppliedPlan,
    carousels: [],
    zipParts,
    deps: { runJob },
  });
  return createElement(
    'div',
    null,
    createElement('button', {
      'data-testid': 'probe-start',
      onClick: () => {
        save.start('Trip', 'zip');
      },
    }),
    createElement(
      'p',
      { 'data-testid': 'probe-progress' },
      save.phase.kind === 'running' ? progressText(save.phase) : save.phase.kind,
    ),
  );
}

describe('SaveAllDialog ZIP part progress', () => {
  // prd 3.17.2 / T66: a split ZIP shows «Часть 1 из {n}» from the first part on
  it('shows «Часть 1 из 3» while the first part of a split ZIP is built', () => {
    seed();
    let report: ((p: { done: number; total: number }) => void) | undefined;
    const runJob = vi.fn<(input: ExportJobInput) => Promise<ExportJobResult>>((input) => {
      report = input.onProgress;
      return new Promise(() => undefined);
    });
    const el = document.createElement('div');
    document.body.append(el);
    host = el;
    const r = createRoot(el);
    root = r;
    act(() => {
      r.render(createElement(SaveAllProbe, { runJob, zipParts: 3 }));
    });
    click('probe-start');

    act(() => {
      report?.({ done: 2, total: 40 });
    });

    expect(q('probe-progress')?.textContent).toBe(
      t('save.progress.zipPart', { k: 1, n: 3, done: 2, total: 40 }),
    );
  });
});

describe('SaveAllDialog progress', () => {
  // prd 3.24.3.2: the ZIP flow says «Скачивание: {done} из {total}» under the shared bar
  it('shows the download count and the bar when the ZIP is built', () => {
    seed();
    let report: ((p: { done: number; total: number }) => void) | undefined;
    const runJob = vi.fn<(input: ExportJobInput) => Promise<ExportJobResult>>((input) => {
      report = input.onProgress;
      return new Promise(() => undefined);
    });
    mount({ runJob, directory: false });
    click('save-all-start');

    act(() => {
      report?.({ done: 2, total: 7 });
    });

    expect(q('save-all-progress-text')?.textContent).toBe(
      t('save.progress.zip', { done: 2, total: 7 }),
    );
    const bar = q('save-all-progress')?.querySelector('[role="progressbar"]');
    expect(bar?.getAttribute('aria-valuenow')).toBe('2');
    expect(bar?.getAttribute('aria-label')).toBe(t('save.downloadLabel'));
  });

  // prd 3.24.3.3: one always-mounted live region announces the start only
  it('announces «Скачивание…» in the live region when the ZIP save starts', () => {
    seed();
    const { runJob } = abortableJob();
    mount({ runJob, directory: false });
    const announce = q('save-all-announce');
    expect(announce?.textContent).toBe('');

    click('save-all-start');

    expect(q('save-all-announce')).toBe(announce);
    expect(announce?.getAttribute('aria-live')).toBe('polite');
    expect(announce?.textContent).toBe(t('save.downloading'));
    expect(q('save-all-progress-text')?.closest('[aria-live]')).toBeNull();
  });
});

describe('SaveAllButton', () => {
  function mountButton(): HTMLButtonElement {
    const el = document.createElement('div');
    document.body.append(el);
    host = el;
    const r = createRoot(el);
    root = r;
    act(() => {
      r.render(createElement(SaveAllButton, { className: '', testId: 'save-all' }));
    });
    return q('save-all') as HTMLButtonElement;
  }

  // prd 3.24.3.3: a small spinner and disabled while any save runs
  it('shows a spinner and is disabled when a save runs', () => {
    seed();
    const button = mountButton();

    act(() => {
      appStore.getState().setExporting(true);
    });
    click('save-all');

    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(q('save-all-spinner')).not.toBeNull();
    expect(q('save-all-dialog')).toBeNull();
  });

  // prd 3.24.3.3 + focus return of the dialog: the trigger of the open dialog stays focusable
  it('returns focus to «Сохранить все» when the dialog is closed while a save runs', async () => {
    seed();
    const button = mountButton();
    act(() => {
      button.focus();
      button.click();
    });
    await vi.waitFor(() => {
      if (q('save-all-dismiss') === null) throw new Error('dialog not loaded');
    });
    act(() => {
      appStore.getState().setExporting(true); // the exporting flag of a running save
    });

    click('save-all-dismiss');

    expect(q('save-all-dialog')).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute('aria-disabled')).toBe('true');
  });

  it('is enabled without a spinner when no save runs', () => {
    seed();

    const button = mountButton();

    expect(button.disabled).toBe(false);
    expect(button.hasAttribute('aria-disabled')).toBe(false);
    expect(q('save-all-spinner')).toBeNull();
  });
});
