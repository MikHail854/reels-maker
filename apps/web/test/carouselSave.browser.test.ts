/**
 * Per-carousel «Сохранить» of a review row (prd 3.22.7.1, prd 3.24.2–3.24.3): target by
 * capability, the two-step share («Готовим {i} из {k}» → «Сохранить в Фото» → `navigator.share`),
 * silent `AbortError`, `E_EXPORT_FAILED` on other share failures (prd 3.22.11), the ZIP download
 * everywhere else with «Скачивание… {i} из {k}», the progress bar and «Скачать снова» while the
 * blob is held, and leaving the group stops a running save. The render itself is replaced
 * (`saveDeps.runJob`), the held download too (`saveDeps.hold`).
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
import type { holdDownload } from '../src/export/download';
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
/** Touch device without Web Share for files (e.g. an old mobile browser). */
const TOUCH_NO_SHARE: SaveCapabilities = {
  coarsePointer: true,
  shareFiles: false,
  directory: false,
};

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

  // prd 3.24.3.1: the share path keeps the bar with «Готовим {i} из {k}»
  it('shows «Готовим {i} из {k}» and the bar while the slides render', () => {
    const { el, report } = startRunning(SHARE);

    report({ done: 2, total: 3 });

    expect(inRow(el, 'a', 'row-save-progress')?.textContent).toBe(
      t('save.row.preparing', { i: 2, k: 3 }),
    );
    expect(inRow(el, 'a', 'row-save-bar')?.getAttribute('aria-valuenow')).toBe('2');
    expect(inRow(el, 'a', 'row-save-progress-short')).toBeNull();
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

/** A fake {@link holdDownload}: records downloads and releases of the held ZIPs. */
function fakeHold() {
  const downloads: string[] = [];
  const released: string[] = [];
  const held: Array<{ release: () => void }> = [];
  const hold = vi.fn<typeof holdDownload>((_blob, fileName, options) => {
    let live = true;
    const kept = {
      fileName,
      download: () => {
        if (live) downloads.push(fileName);
      },
      release: () => {
        if (!live) return;
        live = false;
        released.push(fileName);
        options?.onReleased?.();
      },
    };
    held.push(kept);
    return kept;
  });
  /** Releases the latest held ZIP as its 60 s timer would. */
  const expire = (): void => {
    act(() => {
      held.at(-1)?.release();
    });
  };
  return { hold, downloads, released, expire };
}

function zipOf(fileName: string): CarouselSaveResult {
  return { kind: 'zip', blob: new Blob(['zip']), fileName, fileCount: 3 };
}

/** Saves row `a` as a ZIP (desktop with the directory picker) and waits for the download. */
async function saveZip() {
  const saved = Promise.resolve(zipOf('01 a.zip'));
  const runJob = vi.fn<RunJob>(() => saved);
  const fake = fakeHold();
  const el = mount({ capabilities: () => DESKTOP, runJob, hold: fake.hold });
  click(inRow(el, 'a', 'row-save'));
  await settle(saved);
  return { el, runJob, ...fake };
}

describe('per-carousel save: ZIP download (prd 3.24.2)', () => {
  // prd 3.24.2.1: the folder picker is no longer used for a single carousel
  it('downloads a ZIP when the directory picker exists', async () => {
    const { runJob, hold, downloads } = await saveZip();

    expect(runJob.mock.calls[0]?.[0].destination).toEqual({ kind: 'zip' });
    expect(hold.mock.calls[0]?.[1]).toBe('01 a.zip');
    expect(downloads).toEqual(['01 a.zip']);
  });

  // prd 3.24.2.1: share only with a coarse pointer and Web Share with files
  it('downloads a ZIP when the pointer is coarse but files cannot be shared', async () => {
    const saved = Promise.resolve(zipOf('01 a.zip'));
    const runJob = vi.fn<RunJob>(() => saved);
    const el = mount({ capabilities: () => TOUCH_NO_SHARE, runJob, hold: fakeHold().hold });

    click(inRow(el, 'a', 'row-save-icon'));
    await settle(saved);

    expect(runJob.mock.calls[0]?.[0].destination).toEqual({ kind: 'zip' });
  });

  // prd 3.24.2.2: toast «Архив «{name}» скачан — он в загрузках браузера»
  it('shows the downloaded toast when the ZIP download starts', async () => {
    await saveZip();

    expect(document.body.textContent).toContain(t('save.row.done.zip', { name: '01 a.zip' }));
  });

  // prd 3.24.2.2: «Скачать снова» starts the download of the same blob again
  it('downloads the same ZIP again when «Скачать снова» is clicked', async () => {
    const { el, downloads } = await saveZip();

    click(inRow(el, 'a', 'row-save-again'));

    expect(inRow(el, 'a', 'row-save-again')?.textContent).toBe(t('save.row.again'));
    expect(downloads).toEqual(['01 a.zip', '01 a.zip']);
  });

  // prd 3.24.2.2: the blob is released after 60 s
  it('hides «Скачать снова» when the held ZIP is released by its timer', async () => {
    const { el, expire } = await saveZip();

    expire();

    expect(inRow(el, 'a', 'row-save-again')).toBeNull();
    expect(inRow(el, 'a', 'row-save')).not.toBeNull();
  });

  // prd 3.24.2.2: released on the next save
  it('releases the held ZIP when the next save starts', async () => {
    const { el, released } = await saveZip();

    click(inRow(el, 'a', 'row-save'));

    expect(released).toEqual(['01 a.zip']);
  });

  // prd 3.24.2.2: released when the group is left
  it('releases the held ZIP when the group is left', async () => {
    const { released } = await saveZip();

    act(() => {
      root?.unmount();
    });
    root = null;

    expect(released).toEqual(['01 a.zip']);
  });

  // prd 3.24.2.2, prd 3.13: a reset releases it (trackResource)
  it('releases the held ZIP when the app is reset', async () => {
    const { released } = await saveZip();

    act(() => {
      appStore.getState().reset();
    });

    expect(released).toEqual(['01 a.zip']);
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

  it('returns to «Сохранить» silently when the save is cancelled', async () => {
    const cancelled = rejected<CarouselSaveResult>(new AppError('E_CANCELLED', 'cancelled'));
    const el = mount({ capabilities: () => PLAIN, runJob: () => cancelled });

    click(inRow(el, 'a', 'row-save'));
    await settle(cancelled);

    expect(inRow(el, 'a', 'row-save-error')).toBeNull();
    expect((inRow(el, 'a', 'row-save') as HTMLButtonElement).disabled).toBe(false);
  });

  it('downloads nothing when «Отменить» is clicked while the ZIP is finalised', async () => {
    let report: ((p: ExportProgress) => void) | null = null;
    let finish: (result: CarouselSaveResult) => void = () => undefined;
    const finished = new Promise<CarouselSaveResult>((resolve) => {
      finish = resolve;
    });
    const runJob = vi.fn<RunJob>((input) => {
      report = input.onProgress;
      return finished;
    });
    const fake = fakeHold();
    const el = mount({ capabilities: () => DESKTOP, runJob, hold: fake.hold });
    click(inRow(el, 'a', 'row-save'));
    act(() => {
      report?.({ done: 3, total: 3 });
    });

    click(inRow(el, 'a', 'row-save-cancel'));
    finish(zipOf('01 a.zip'));
    await settle(finished);

    expect(fake.hold).not.toHaveBeenCalled();
    expect(fake.downloads).toEqual([]);
    expect(document.body.textContent).not.toContain(t('save.row.done.zip', { name: '01 a.zip' }));
    expect(inRow(el, 'a', 'row-save-again')).toBeNull();
    expect((inRow(el, 'a', 'row-save') as HTMLButtonElement).disabled).toBe(false);
  });

  // prd 3.22.6.8: a carousel excluded from saving has no number and cannot be saved
  it('disables «Сохранить» when the carousel is excluded from saving', () => {
    const el = mount({ capabilities: () => PLAIN, runJob: vi.fn<RunJob>() });

    expect((inRow(el, 'b', 'row-save') as HTMLButtonElement).disabled).toBe(true);
  });
});

/** Starts a save of row `a` that never ends; returns the progress reporter. */
function startRunning(capabilities: SaveCapabilities) {
  let report: ((p: ExportProgress) => void) | null = null;
  const runJob = vi.fn<RunJob>((input) => {
    report = input.onProgress;
    return new Promise(() => undefined);
  });
  const el = mount({ capabilities: () => capabilities, runJob, navigator: {} });
  click(inRow(el, 'a', 'row-save'));
  return {
    el,
    report: (p: ExportProgress) => {
      act(() => {
        report?.(p);
      });
    },
  };
}

describe('per-carousel save: progress (prd 3.24.3)', () => {
  // prd 3.24.3.1: «Скачивание…» before the first count
  it('shows «Скачивание…» before the first count when downloading', () => {
    const { el } = startRunning(DESKTOP);

    expect(inRow(el, 'a', 'row-save-progress')?.textContent).toBe(t('save.downloading'));
  });

  it('shows «Скачивание… {i} из {k}» and «{i}/{k}» for phones when slides are rendered', () => {
    const { el, report } = startRunning(DESKTOP);

    report({ done: 2, total: 3 });

    expect(inRow(el, 'a', 'row-save-progress')?.textContent).toBe(
      t('save.row.downloading', { i: 2, k: 3 }),
    );
    expect(inRow(el, 'a', 'row-save-progress-short')?.textContent).toBe('2/3');
  });

  // prd 3.24.3.1: role=progressbar, aria-valuemin 0 / max k / now i, «Ход скачивания»
  it('shows the progress bar with the rendered and total slides when downloading', () => {
    const { el, report } = startRunning(DESKTOP);

    report({ done: 2, total: 3 });

    const bar = inRow(el, 'a', 'row-save-bar');
    expect(bar?.getAttribute('role')).toBe('progressbar');
    expect(bar?.getAttribute('aria-label')).toBe(t('save.downloadLabel'));
    expect([
      bar?.getAttribute('aria-valuemin'),
      bar?.getAttribute('aria-valuemax'),
      bar?.getAttribute('aria-valuenow'),
    ]).toEqual(['0', '3', '2']);
  });

  // prd 3.24.3.1: finalising the ZIP shows the bar full and «{k} из {k}»
  it('shows the bar full when the last slide is rendered', () => {
    const { el, report } = startRunning(DESKTOP);

    report({ done: 3, total: 3 });

    const fill = inRow(el, 'a', 'row-save-bar')?.firstElementChild as HTMLElement | null;
    expect(fill?.style.width).toBe('100%');
    expect(inRow(el, 'a', 'row-save-progress')?.textContent).toBe(
      t('save.row.downloading', { i: 3, k: 3 }),
    );
  });

  // prd 3.24.3.3: only the start is announced, the per-slide count is not a live region
  it('announces the start only when slides are rendered', () => {
    const { el, report } = startRunning(DESKTOP);

    report({ done: 2, total: 3 });

    expect(inRow(el, 'a', 'row-save-announce')?.textContent).toBe(t('save.downloading'));
    expect(inRow(el, 'a', 'row-save-progress')?.closest('[aria-live]')).toBeNull();
  });

  it('hides the progress bar when no save runs', () => {
    const el = mount({ capabilities: () => DESKTOP, runJob: vi.fn<RunJob>() });

    expect(inRow(el, 'a', 'row-save-bar')).toBeNull();
  });
});

describe('per-carousel save: lifecycle', () => {
  // prd 3.22.6.4: the «all» view mounts several groups; one save at a time across them
  it('disables «Сохранить» while a save of another group runs', () => {
    const runJob = vi.fn<RunJob>(() => new Promise(() => undefined));
    const el = mount({ capabilities: () => PLAIN, runJob });

    act(() => {
      appStore.getState().setExporting(true);
    });
    click(inRow(el, 'a', 'row-save'));

    expect((inRow(el, 'a', 'row-save') as HTMLButtonElement).disabled).toBe(true);
    expect(runJob).not.toHaveBeenCalled();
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
