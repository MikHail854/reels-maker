/** Texts of the save-all dialog (prd 3.22.7.2, prd 3.17.2). */
import { t, tPlural } from '../app/i18n/ru';
import { estimateMegabytes, type ExportSummary } from '../export/summary';
import type { SaveAllPhase } from './useSaveAll';

/** «{c} каруселей · {s} слайдов · ≈ {MB} МБ» (prd 3.22.7.2). */
export function summaryLine(summary: ExportSummary): string {
  return t('save.all.summary', {
    carousels: tPlural('save.all.carousels', summary.carousels),
    slides: tPlural('save.all.slides', summary.slides),
    mb: estimateMegabytes(summary.estimatedBytes),
  });
}

/** Progress text; «Часть {k} из {n}: …» when the ZIP has several parts (prd 3.17.2). */
export function progressText(phase: Extract<SaveAllPhase, { kind: 'running' }>): string {
  const { progress, part } = phase;
  if (progress === null) return t('save.preparing');
  const { done, total } = progress;
  if (part === null || part.partCount <= 1) return t('save.progress', { done, total });
  return t('save.progress.part', { k: part.index, n: part.partCount, done, total });
}
