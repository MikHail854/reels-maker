import { AppError, ERROR_CODES } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import { errorIdText, errorText, pluralForm, ru, t, tPlural } from './ru';

describe('t', () => {
  it('returns the dictionary string when the key exists', () => {
    const key = 'app.title';

    const text = t(key);

    expect(text).toBe(ru[key]);
  });

  it('fills placeholders when params are given', () => {
    const text = t('processing.count', { done: 3, total: 10 });

    expect(text).toBe('3 из 10');
  });
});

describe('ru', () => {
  it('has a non-empty string for every key when the dictionary is loaded', () => {
    const entries = Object.entries(ru);

    const empty = entries.filter(([, value]) => value.trim() === '');

    expect(empty).toEqual([]);
  });
});

describe('errorText', () => {
  it('has a non-empty message for every ErrorCode', () => {
    // prd §4: every code has a RU message
    const texts = ERROR_CODES.map((code) => errorText(new AppError(code)));

    expect(texts.filter((text) => text.trim() === '' || text.includes('{'))).toEqual([]);
  });

  it('shows the PRD message of a blocking error', () => {
    // prd §4 E_UNSUPPORTED_BROWSER
    const text = errorText(new AppError('E_UNSUPPORTED_BROWSER'));

    expect(text).toBe('Браузер не поддерживается. Используйте актуальный Chrome или Edge');
  });

  it('includes the analysable count when too many files were picked', () => {
    // prd 3.1.3
    const error = new AppError('E_TOO_MANY_FILES', 'x', { details: { total: 3412, kept: 3000 } });

    expect(errorText(error)).toBe('Взяли первые 3000 файлов из 3412');
  });

  it('distinguishes the faces model when a face model failed', () => {
    const faces = new AppError('E_MODEL_LOAD_FAILED', 'x', {
      details: { asset: 'face-landmarker' },
    });
    const embedding = new AppError('E_MODEL_LOAD_FAILED', 'x', {
      details: { asset: 'clip-b32-openai' },
    });

    expect(errorText(faces)).toBe('Модель лиц недоступна — лица не учитываются');
    expect(errorText(embedding)).toBe('ИИ-модель недоступна — отбор будет проще');
  });

  it('names the face identity model when only SFace failed (faces are still used)', () => {
    // prd 3.16.3
    const identity = new AppError('E_MODEL_LOAD_FAILED', 'x', {
      details: { asset: 'sface-2021dec' },
    });

    expect(errorText(identity)).toBe(
      'Модель узнавания людей недоступна — случайные люди в кадре не распознаются',
    );
  });

  it.each([
    ['quota', 'Не хватает места для кэша — повторный анализ будет дольше'],
    [
      'unavailable',
      'Кэш недоступен (приватный режим или запрет браузера) — повторный анализ будет дольше',
    ],
    ['blocked', 'Кэш занят другой вкладкой Trip Pack — закройте её, чтобы анализ сохранялся'],
    ['lost', 'Браузер очистил кэш — часть анализа повторится'],
    ['failed', 'Не удалось сохранить кэш — повторный анализ будет дольше'],
  ])('shows the storage message for reason %s', (reason, expected) => {
    const error = new AppError('E_STORAGE_QUOTA', 'x', { details: { reason } });

    expect(errorText(error)).toBe(expected);
  });

  it('appends the export reason when an export failed', () => {
    // prd 3.12.4
    const error = new AppError('E_EXPORT_FAILED', 'x', { details: { reason: 'permission' } });

    expect(errorText(error)).toBe('Не удалось сохранить: нет доступа к папке');
  });

  it('falls back to an unknown reason when the export reason is not in the dictionary', () => {
    const error = new AppError('E_EXPORT_FAILED', 'x', { details: { reason: 'weird' } });

    expect(errorText(error)).toBe('Не удалось сохранить: неизвестная ошибка');
  });
});

describe('errorIdText', () => {
  it('shows the error id when the error carries one', () => {
    // prd §4 E_INTERNAL: error id shown
    const error = new AppError('E_INTERNAL', 'x', { details: { errorId: 'ab12cd34' } });

    expect(errorIdText(error)).toBe('Код ошибки: ab12cd34');
  });

  it('returns null when the error has no id', () => {
    expect(errorIdText(new AppError('E_NO_VALID_MEDIA'))).toBeNull();
  });
});

describe('pluralForm', () => {
  it.each([
    [1, 'one'],
    [21, 'one'],
    [101, 'one'],
    [2, 'few'],
    [4, 'few'],
    [22, 'few'],
    [0, 'many'],
    [5, 'many'],
    [11, 'many'],
    [12, 'many'],
    [14, 'many'],
    [111, 'many'],
    [25, 'many'],
  ] as const)('answers %s → %s', (n, form) => {
    expect(pluralForm(n)).toBe(form);
  });
});

// prd 3.22.5: «Около {m} минут» / «Меньше минуты», «{N} файлов» with correct Russian plurals.
describe('tPlural', () => {
  it('uses the genitive after «Около» for every count', () => {
    expect(tPlural('processing.eta', 1)).toBe('Около 1 минуты');
    expect(tPlural('processing.eta', 3)).toBe('Около 3 минут');
    expect(tPlural('processing.eta', 7)).toBe('Около 7 минут');
    expect(tPlural('processing.eta', 21)).toBe('Около 21 минуты');
  });

  it('declines the file count of the processing line', () => {
    expect(tPlural('processing.intro', 1)).toMatch(/^1 файл\. /);
    expect(tPlural('processing.intro', 3)).toMatch(/^3 файла\. /);
    expect(tPlural('processing.intro', 120)).toMatch(/^120 файлов\. /);
  });
});
