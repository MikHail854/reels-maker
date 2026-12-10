/**
 * Per-carousel «Сохранить» of a review row (prd 3.22.7.1): target by capability, the two-step
 * share («Готовим {i}/{k}» → «Сохранить в Фото» → `navigator.share`), silent `AbortError`,
 * `E_EXPORT_FAILED` on other share failures (prd 3.22.11), folder / ZIP saves, and leaving the
 * group stops a running save. The render itself is replaced (`saveDeps.runJob`).
 */
import {
  AppError,
  type AppliedPlan,
  EMPTY_PLAN_OVERRIDES,
  type PlanOverrides,
} from '@trip-pack/core';
import type { ExportProgress } from '@trip-pack/export-web';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { t } from '../src/app/i18n/ru';
import { appStore } from '../src/app/store';
import type { CarouselSaveInput, CarouselSaveResult } from '../src/export/exportJob';
import type { TripSession } from '../src/pipeline/session';
import { GroupView } from '../src/review/GroupView';
import { reviewModel } from '../src/review/layout';
import type { SaveCapabilities } from '../src/review/saveTarget';
import { may, planOf, UTC_START } from '../src/review/testPlan';
import type { CarouselSaveDeps } from '../src/review/useCarouselSave';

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

const SHARE: SaveCapabilities = { coarsePointer: true, shareFiles: true, directory: false };
const DESKTOP: SaveCapabilities = { coarsePointer: false, shareFiles: false, directory: true };
const PLAIN: SaveCapabilities = { coarsePointer: false, shareFiles: false, directory: false };

const FILES = [
  new File([new Uint8Array(1)], '01.jpg', { type: 'image/jpeg' }),
  new File([new Uint8Array(1)], '02.jpg', { type: 'image/jpeg' }),
];

type RunJob = (input: CarouselSaveInput) => Promise<CarouselSaveResult>;

/** One day with carousels `a` (3 slides) and `b` (excluded from saving). */
function mount(deps: Partial<CarouselSaveDeps>): HTMLElement {
  const plan = planOf([
    { id: 'a', dateFrom: may(1, 9) },
    { id: 'b', dateFrom: may(1, 12) },
  ]);
  const overrides: PlanOverrides = {
    ...EMPTY_PLAN_OVERRIDES,
    carousels: { b: { excludedFromExport: true } },
  };
  const applied: AppliedPlan = { plan, skipCarousels: ['b'] };
  const session = {
    items: [],
    offsetResolver: () => 0,
    overrides,
    ingest: { files: new Map() },
  } as unknown as TripSession;
  appStore.setState({ session, applied, plan, overrides });
  const entry = reviewModel(plan, overrides, UTC_START).entries[0];
  if (entry === undefined) throw new Error('no day group');
  const el = document.createElement('div');
  document.body.append(el);
  host = el;
  const r = createRoot(el);
  root = r;
  act(() => {
    r.render(
      createElement(GroupView, {
        entry,
        look: 'natural',
        format: '4:5',
        captions: null,
        suspects: [],
        editingKey: null,
        onEdit: () => undefined,
        renderEditor: () => null,
        onOpenSlide: () => undefined,
        onOpenSuspect: () => undefined,
        onAdd: () => undefined,
        onMove: () => undefined,
        saveDeps: deps,
      }),
    );
  });
  return el;
}

function inRow(el: HTMLElement, key: string, testId: string): HTMLElement | null {
  return el.querySelector<HTMLElement>(
    `[data-testid="carousel-row"][data-key="${key}"] [data-testid="${testId}"]`,
  );
}

function click(target: HTMLElement | null): void {
  if (target === null) throw new Error('no element');
  act(() => {
    target.click();
  });
}

/** A rejected promise already marked as handled (the code under test handles it later). */
function rejected<T>(error: Error): Promise<T> {
  const promise = Promise.reject<T>(error);
  promise.catch(() => undefined);
  return promise;
}

async function settle(promise: Promise<unknown>): Promise<void> {
  await act(async () => {
    await promise.catch(() => undefined);
  });
}

/** Renders the slides for sharing and waits for «Сохранить в Фото». */
async function prepareShare(share: (data: ShareData) => Promise<void>) {
  const rendered = Promise.resolve<CarouselSaveResult>({ kind: 'files', files: FILES });
  const runJob = vi.fn<RunJob>(() => rendered);
  const nav = { canShare: () => true, share: vi.fn(share) };
  const el = mount({ capabilities: () => SHARE, runJob, navigator: nav });
  click(inRow(el, 'a', 'row-save'));
  await settle(rendered);
  return { el, runJob, nav };
}

describe('per-carousel save: share (prd 3.22.7.1)', () => {
  it('renders the slides for sharing when the pointer is coarse and files can be shared', async () => {
    const { el, runJob } = await prepareShare(() => Promise.resolve());

    expect(runJob.mock.calls[0]?.[0].destination).toEqual({ kind: 'share' });
    expect(runJob.mock.calls[0]?.[0].job.key).toBe('a');
    expect(inRow(el, 'a', 'row-share')?.textContent).toBe(t('save.row.share'));
  });

  it('shows «Готовим {i}/{k}» while the slides render', () => {
    let report: ((p: ExportProgress) => void) | null = null;
    const runJob = vi.fn<RunJob>((input) => {
      report = input.onProgress;
      return new Promise(() => undefined);
    });
    const el = mount({ capabilities: () => SHARE, runJob, navigator: {} });
    click(inRow(el, 'a', 'row-save'));

    act(() => {
      report?.({ done: 2, total: 3 });
    });

    expect(inRow(el, 'a', 'row-save-progress')?.textContent).toBe(
      t('save.row.preparing', { i: 2, k: 3 }),
    );
  });

  it('shares the rendered files from the «Сохранить в Фото» click', async () => {
    const { el, nav } = await prepareShare(() => Promise.resolve());

    click(inRow(el, 'a', 'row-share'));
    await settle(Promise.resolve());

    expect(nav.share).toHaveBeenCalledWith({ files: FILES });
    expect(inRow(el, 'a', 'row-share')).toBeNull();
    expect(inRow(el, 'a', 'row-save')).not.toBeNull();
  });

  it('stays silent and keeps the files when the share sheet is dismissed', async () => {
    const dismissed = new DOMException('dismissed', 'AbortError');
    const { el } = await prepareShare(() => rejected(dismissed));

    click(inRow(el, 'a', 'row-share'));
    await settle(Promise.resolve());

    expect(inRow(el, 'a', 'row-save-error')).toBeNull();
    expect(inRow(el, 'a', 'row-share')).not.toBeNull();
  });

  // prd 3.22.11: other share failures → E_EXPORT_FAILED
  it('shows E_EXPORT_FAILED when sharing fails', async () => {
    const { el } = await prepareShare(() =>
      Promise.reject(new DOMException('no', 'NotAllowedError')),
    );

    click(inRow(el, 'a', 'row-share'));
    await settle(Promise.resolve());

    expect(inRow(el, 'a', 'row-save-error')?.dataset['code']).toBe('E_EXPORT_FAILED');
  });
});

describe('per-carousel save: folder and ZIP (prd 3.22.7.1)', () => {
  it('writes into the picked folder when the directory picker exists', async () => {
    const directory = { name: 'Pictures' } as FileSystemDirectoryHandle;
    const picked = Promise.resolve(directory);
    const saved = Promise.resolve<CarouselSaveResult>({
      kind: 'directory',
      folderName: '01 a',
      fileCount: 3,
    });
    const runJob = vi.fn<RunJob>(() => saved);
    const el = mount({ capabilities: () => DESKTOP, pickDirectory: () => picked, runJob });

    click(inRow(el, 'a', 'row-save'));
    await settle(picked);
    await settle(saved);

    expect(runJob.mock.calls[0]?.[0].destination).toEqual({ kind: 'directory', directory });
    expect(document.body.textContent).toContain(t('save.row.done.directory', { name: '01 a' }));
  });

  it('returns to «Сохранить» when the folder picker is dismissed', async () => {
    const dismissed = rejected<FileSystemDirectoryHandle>(new AppError('E_CANCELLED', 'dismissed'));
    const runJob = vi.fn<RunJob>();
    const el = mount({ capabilities: () => DESKTOP, pickDirectory: () => dismissed, runJob });

    click(inRow(el, 'a', 'row-save'));
    await settle(dismissed);

    expect(runJob).not.toHaveBeenCalled();
    expect(inRow(el, 'a', 'row-save-error')).toBeNull();
    expect((inRow(el, 'a', 'row-save') as HTMLButtonElement).disabled).toBe(false);
  });

  it('downloads a ZIP when neither share nor the directory picker is available', async () => {
    const saved = Promise.resolve<CarouselSaveResult>({
      kind: 'zip',
      fileName: '01 a.zip',
      fileCount: 3,
    });
    const runJob = vi.fn<RunJob>(() => saved);
    const el = mount({ capabilities: () => PLAIN, runJob });

    click(inRow(el, 'a', 'row-save'));
    await settle(saved);

    expect(runJob.mock.calls[0]?.[0].destination).toEqual({ kind: 'zip' });
    expect(document.body.textContent).toContain(t('save.row.done.zip', { name: '01 a.zip' }));
  });

  // prd 3.22.11
  it('shows the error when the save fails', async () => {
    const failed = rejected<CarouselSaveResult>(
      new AppError('E_EXPORT_FAILED', 'x', { details: { reason: 'write_failed' } }),
    );
    const el = mount({ capabilities: () => PLAIN, runJob: () => failed });

    click(inRow(el, 'a', 'row-save'));
    await settle(failed);

    expect(inRow(el, 'a', 'row-save-error')?.dataset['code']).toBe('E_EXPORT_FAILED');
  });

  // prd 3.22.6.8: a carousel excluded from saving has no number and cannot be saved
  it('disables «Сохранить» when the carousel is excluded from saving', () => {
    const el = mount({ capabilities: () => PLAIN, runJob: vi.fn<RunJob>() });

    expect((inRow(el, 'b', 'row-save') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('per-carousel save: lifecycle', () => {
  it('starts no save when the folder is picked after the group was left', async () => {
    let pick: (directory: FileSystemDirectoryHandle) => void = () => undefined;
    const picked = new Promise<FileSystemDirectoryHandle>((resolve) => {
      pick = resolve;
    });
    const runJob = vi.fn<RunJob>();
    const el = mount({ capabilities: () => DESKTOP, pickDirectory: () => picked, runJob });
    click(inRow(el, 'a', 'row-save'));
    act(() => {
      root?.unmount();
    });
    root = null;

    pick({ name: 'Pictures' } as FileSystemDirectoryHandle);
    await settle(picked);

    expect(runJob).not.toHaveBeenCalled();
    expect(appStore.getState().exporting).toBe(false);
  });

  it('aborts the running save when the group is left', () => {
    let signal: AbortSignal | null = null;
    const runJob = vi.fn<RunJob>((input) => {
      signal = input.signal;
      return new Promise(() => undefined);
    });
    const el = mount({ capabilities: () => PLAIN, runJob });
    click(inRow(el, 'a', 'row-save'));

    act(() => {
      root?.unmount();
    });
    root = null;

    expect((signal as AbortSignal | null)?.aborted).toBe(true);
  });

  it('aborts the running save when «Отменить» is clicked', () => {
    let signal: AbortSignal | null = null;
    const runJob = vi.fn<RunJob>((input) => {
      signal = input.signal;
      return new Promise(() => undefined);
    });
    const el = mount({ capabilities: () => PLAIN, runJob });
    click(inRow(el, 'a', 'row-save'));

    click(inRow(el, 'a', 'row-save-cancel'));

    expect((signal as AbortSignal | null)?.aborted).toBe(true);
  });
});

describe('per-carousel save: prepared files', () => {
  // prd 3.22.7.1: prepared files are released when the user leaves the group
  it('drops the prepared slides when the group is left before sharing', async () => {
    const { nav, runJob } = await prepareShare(() => Promise.resolve());
    act(() => {
      root?.unmount();
    });
    root = null;
    host?.remove();

    const el = mount({ capabilities: () => SHARE, runJob, navigator: nav });

    expect(inRow(el, 'a', 'row-share')).toBeNull();
    expect(inRow(el, 'a', 'row-save')).not.toBeNull();
    expect(nav.share).not.toHaveBeenCalled();
  });

  // prd 3.22.11: sharing is re-checked at the click; refused → E_EXPORT_FAILED, no share call
  it('shows E_EXPORT_FAILED without sharing when canShare refuses the files at the click', async () => {
    const rendered = Promise.resolve<CarouselSaveResult>({ kind: 'files', files: FILES });
    const nav = { canShare: vi.fn(() => true), share: vi.fn(() => Promise.resolve()) };
    const el = mount({ capabilities: () => SHARE, runJob: () => rendered, navigator: nav });
    click(inRow(el, 'a', 'row-save'));
    await settle(rendered);
    nav.canShare.mockReturnValue(false);

    click(inRow(el, 'a', 'row-share'));

    expect(inRow(el, 'a', 'row-save-error')?.dataset['code']).toBe('E_EXPORT_FAILED');
    expect(nav.share).not.toHaveBeenCalled();
  });
});

describe('per-carousel save: folder picker failure', () => {
  // prd 3.22.11: a picker failure other than a dismissal is shown on the row
  it('shows the error when the folder picker fails', async () => {
    const failure = rejected<FileSystemDirectoryHandle>(
      new AppError('E_EXPORT_FAILED', 'picker', { details: { reason: 'no_directory_api' } }),
    );
    const runJob = vi.fn<RunJob>();
    const el = mount({ capabilities: () => DESKTOP, pickDirectory: () => failure, runJob });

    click(inRow(el, 'a', 'row-save'));
    await settle(failure);

    expect(inRow(el, 'a', 'row-save-error')?.dataset['code']).toBe('E_EXPORT_FAILED');
    expect(runJob).not.toHaveBeenCalled();
  });
});
