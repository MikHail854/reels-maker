/**
 * Export dialog and outcome for originals in the ZIP (prd 3.17.2): the originals toggles are
 * offered for the ZIP target too, the summary shows the originals size and the part estimate, and
 * a split ZIP offers «Скачать часть {k+1}» after each part (also again after a cancelled part).
 */
import { AppError } from '@trip-pack/core';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { t } from '../src/app/i18n/ru';
import { ExportDialog } from '../src/components/ExportDialog';
import type { ExportJobResult, NextZipPartJob, PreparedZipPart } from '../src/export/exportJob';
import type { ExportChoice, ExportSummary } from '../src/export/summary';
import { ExportOutcome, type ExportOutcomeProps } from '../src/screens/Export';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const GIB = 1024 ** 3;

let root: Root | null = null;
let host: HTMLElement | null = null;

function render(element: ReturnType<typeof createElement>): HTMLElement {
  const el = document.createElement('div');
  document.body.append(el);
  host = el;
  const r = createRoot(el);
  root = r;
  act(() => {
    r.render(element);
  });
  return el;
}

function byTestId(el: HTMLElement, id: string): HTMLElement | null {
  return el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
}

const SUMMARY: ExportSummary = {
  carousels: 3,
  slides: 20,
  skippedCarousels: 0,
  originals: 400,
  originalsBytes: 2.5 * GIB,
  zipParts: 3,
  files: 420,
};

function dialog(choice: ExportChoice, summary: ExportSummary = SUMMARY) {
  const onChoice = vi.fn<(choice: ExportChoice) => void>();
  const el = render(
    createElement(ExportDialog, {
      choice,
      onChoice,
      directorySupported: false,
      tripName: 'Trip',
      onTripName: () => undefined,
      summary,
      onStart: () => undefined,
    }),
  );
  return { el, onChoice };
}

const nextPart: NextZipPartJob = () => Promise.reject(new Error('not called'));

function zipResult(index: number, partCount: number, next: NextZipPartJob | null): ExportJobResult {
  return {
    kind: 'zip',
    part: { index, partCount, fileName: `Trip — часть ${String(index)}.zip`, fileCount: 10 },
    totalFiles: 10 * index,
    nextPart: next,
  };
}

function outcome(phase: ExportOutcomeProps['phase']) {
  const onPart = vi.fn<ExportOutcomeProps['onPart']>();
  const onDownload = vi.fn<ExportOutcomeProps['onDownload']>();
  const el = render(
    createElement(ExportOutcome, {
      phase,
      onPart,
      onDownload,
      onAgain: () => undefined,
      onReview: () => undefined,
    }),
  );
  return { el, onPart, onDownload };
}

const PREPARED: PreparedZipPart = {
  part: { index: 2, partCount: 3, fileName: 'Trip — часть 2.zip', fileCount: 10 },
  download: () => zipResult(2, 3, nextPart),
  release: () => undefined,
};

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

describe('ExportDialog', () => {
  // prd 3.17.2: the originals toggle (+ videos) is available for the ZIP target, default on
  it('offers the originals and videos toggles when the target is a ZIP', () => {
    const { el, onChoice } = dialog({ target: 'zip', originals: true, includeVideos: true });
    const originals = byTestId(el, 'export-originals') as HTMLInputElement;

    act(() => {
      originals.click();
    });

    expect(originals.checked).toBe(true);
    expect((byTestId(el, 'export-videos') as HTMLInputElement).checked).toBe(true);
    expect(onChoice).toHaveBeenCalledWith({ target: 'zip', originals: false, includeVideos: true });
  });

  // prd 3.17.2: total size of the originals and «Частей архива (по 1 ГБ): ≈ {n}»
  it('shows the originals size and the part estimate when the ZIP needs several parts', () => {
    const { el } = dialog({ target: 'zip', originals: true, includeVideos: true });

    expect(byTestId(el, 'export-summary-originals')?.textContent).toBe(
      t('export.summary.originals', { n: 400, size: '2,5 ГБ' }),
    );
    expect(byTestId(el, 'export-summary-parts')?.textContent).toBe(
      t('export.summary.parts', { n: 3 }),
    );
  });

  it('hides the part estimate when everything fits into one part', () => {
    const { el } = dialog(
      { target: 'zip', originals: true, includeVideos: true },
      { ...SUMMARY, originalsBytes: 300 * 1024 ** 2, zipParts: 1 },
    );

    expect(byTestId(el, 'export-summary-parts')).toBeNull();
    expect(byTestId(el, 'export-summary-originals')?.textContent).toContain('300 МБ');
  });

  // prd 3.17.2: privacy text
  it('shows the privacy text about slides and unchanged originals', () => {
    const { el } = dialog({ target: 'zip', originals: true, includeVideos: true });

    expect(el.textContent).toContain(
      'Всё сохраняется только на этом устройстве. В слайдах каруселей нет метаданных и геолокации; оригиналы копируются без изменений, со всеми их данными.',
    );
  });
});

describe('ExportOutcome', () => {
  // prd 3.17.2: «Часть {k} скачана. Подготовить часть {k+1}»
  it('offers to prepare the next part when a part of a split ZIP is downloaded', () => {
    const { el, onPart } = outcome({ kind: 'done', result: zipResult(1, 3, nextPart) });
    const button = byTestId(el, 'export-next-part');

    act(() => {
      button?.click();
    });

    expect(byTestId(el, 'export-part-done')?.textContent).toContain(
      t('export.part.done', { k: 1 }),
    );
    expect(button?.textContent).toBe(t('export.part.prepare', { k: 2 }));
    expect(byTestId(el, 'export-done')).toBeNull();
    expect(onPart).toHaveBeenCalledWith({ index: 2, partCount: 3, run: nextPart });
  });

  // prd 3.17.2: «Скачать часть {k}» under a fresh click once the part is built
  it('offers the download of a built part when it is ready', () => {
    const { el, onDownload } = outcome({ kind: 'ready', prepared: PREPARED });
    const button = byTestId(el, 'export-download-part');

    act(() => {
      button?.click();
    });

    expect(byTestId(el, 'export-part-ready')?.textContent).toContain(
      t('export.part.ready', { k: 2 }),
    );
    expect(button?.textContent).toBe(t('export.part.download', { k: 2 }));
    expect(byTestId(el, 'export-next-part')).toBeNull();
    expect(onDownload).toHaveBeenCalledWith(PREPARED);
  });

  // prd 3.17.2: leaving the screen means saving the remaining parts again
  it('shows the leave hint while parts remain', () => {
    const phases: ReadonlyArray<ExportOutcomeProps['phase']> = [
      { kind: 'done', result: zipResult(1, 3, nextPart) },
      { kind: 'ready', prepared: PREPARED },
      { kind: 'cancelled', folderName: null, resume: { index: 2, partCount: 3, run: nextPart } },
    ];

    const hints = phases.map((phase) => {
      const { el } = outcome(phase);
      const text = byTestId(el, 'export-leave-hint')?.textContent;
      act(() => root?.unmount());
      return text;
    });

    expect(hints).toEqual(phases.map(() => t('export.part.leaveHint')));
  });

  it('shows no leave hint when the last part is downloaded', () => {
    const { el } = outcome({ kind: 'done', result: zipResult(3, 3, null) });

    expect(byTestId(el, 'export-leave-hint')).toBeNull();
  });

  // prd 3.17.2: done text adapted to parts
  it('shows the part and file counts when the last part is downloaded', () => {
    const { el } = outcome({ kind: 'done', result: zipResult(3, 3, null) });

    expect(byTestId(el, 'export-done')?.textContent).toContain(
      t('export.done.parts', { n: 3, m: 30 }),
    );
    expect(byTestId(el, 'export-next-part')).toBeNull();
  });

  it('names the archive when the ZIP is one part', () => {
    const result: ExportJobResult = {
      kind: 'zip',
      part: { index: 1, partCount: 1, fileName: 'Trip.zip', fileCount: 12 },
      totalFiles: 12,
      nextPart: null,
    };

    const { el } = outcome({ kind: 'done', result });

    expect(byTestId(el, 'export-done')?.textContent).toContain(
      t('export.done.zip', { name: 'Trip.zip', n: 12 }),
    );
  });

  // prd 3.17.2: cancel stops the current part, earlier parts stay → it can be built again
  it('offers the stopped part again when a part was cancelled', () => {
    const resume = { index: 2, partCount: 3, run: nextPart };
    const { el, onPart } = outcome({ kind: 'cancelled', folderName: null, resume });

    act(() => {
      byTestId(el, 'export-next-part')?.click();
    });

    expect(byTestId(el, 'export-cancelled')).not.toBeNull();
    expect(onPart).toHaveBeenCalledWith(resume);
    expect(byTestId(el, 'export-again')?.textContent).toBe(t('export.retry'));
  });

  it('shows no part button when a whole export failed', () => {
    const error = new AppError('E_EXPORT_FAILED', 'x', { details: { reason: 'quota' } });

    const { el } = outcome({ kind: 'failed', error, folderName: null, resume: null });

    expect(byTestId(el, 'export-next-part')).toBeNull();
  });
});
