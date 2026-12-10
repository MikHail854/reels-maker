/** Texts of the save-all dialog (prd 3.22.7.2, prd 3.17.2, prd 3.24.3.2). */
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

/**
 * Progress text (prd 3.24.3.2): a ZIP download «Скачивание: {done} из {total}» («Часть {k} из {n}:
 * скачивание {done} из {total}» when the ZIP has several parts, prd 3.17.2), a folder «Сохранено
 * {done} из {total}»; before the first count «Скачивание…» / «Готовим…».
 */
export function progressText(phase: Extract<SaveAllPhase, { kind: 'running' }>): string {
  const { progress, part, target } = phase;
  const zip = target === 'zip';
  if (progress === null) return t(zip ? 'save.downloading' : 'save.preparing');
  const { done, total } = progress;
  if (!zip) return t('save.progress', { done, total });
  if (part === null || part.partCount <= 1) return t('save.progress.zip', { done, total });
  return t('save.progress.zipPart', { k: part.index, n: part.partCount, done, total });
}
