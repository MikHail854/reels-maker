import { describe, expect, it } from 'vitest';

import type { ExportSummary } from '../export/summary';
import { progressText, summaryLine } from './saveAllText';

const MIB = 1024 ** 2;

function summary(carousels: number, slides: number): ExportSummary {
  return {
    carousels,
    slides,
    skippedCarousels: 0,
    estimatedBytes: slides * 1.5 * MIB,
    zipParts: 1,
    files: slides,
  };
}

describe('summaryLine', () => {
  // prd 3.22.7.2: «{c} каруселей · {s} слайдов · ≈ {MB} МБ», rounded to 10 MB
  it('shows counts with plural forms and the estimate rounded to 10 MB', () => {
    expect(summaryLine(summary(12, 85))).toBe('12 каруселей · 85 слайдов · ≈ 130 МБ');
  });

  it('uses the singular and few forms when the counts need them', () => {
    expect(summaryLine(summary(1, 3))).toBe('1 карусель · 3 слайда · ≈ 10 МБ');
  });
});

describe('progressText', () => {
  // prd 3.24.3.2
  it('shows «Скачивание…» before the first count when the save is a ZIP', () => {
    expect(progressText({ kind: 'running', target: 'zip', progress: null, part: null })).toBe(
      'Скачивание…',
    );
  });

  it('shows «Готовим…» before the first count when the save goes to a folder', () => {
    expect(progressText({ kind: 'running', target: 'directory', progress: null, part: null })).toBe(
      'Готовим…',
    );
  });

  // prd 3.24.3.2: ZIP wording
  it('shows the download count when the ZIP is one part', () => {
    const text = progressText({
      kind: 'running',
      target: 'zip',
      progress: { done: 3, total: 20 },
      part: { index: 1, partCount: 1 },
    });

    expect(text).toBe('Скачивание: 3 из 20');
  });

  // prd 3.24.3.2, prd 3.17.2: «Часть {k} из {n}» for a split ZIP
  it('names the part when the ZIP has several parts', () => {
    const text = progressText({
      kind: 'running',
      target: 'zip',
      progress: { done: 3, total: 20 },
      part: { index: 2, partCount: 3 },
    });

    expect(text).toBe('Часть 2 из 3: скачивание 3 из 20');
  });

  // prd 3.24.3.2: the folder flow keeps «Сохранено {done} из {total}»
  it('shows the saved count when the save goes to a folder', () => {
    const text = progressText({
      kind: 'running',
      target: 'directory',
      progress: { done: 3, total: 20 },
      part: null,
    });

    expect(text).toBe('Сохранено 3 из 20');
  });
});
