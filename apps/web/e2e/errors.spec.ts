/**
 * Error and degradation paths (prd §4, 3.9.3, 3.13): nothing to analyse → blocking
 * `E_NO_VALID_MEDIA`; models unavailable → `E_MODEL_LOAD_FAILED` warning and the run still
 * completes; IndexedDB quota → `E_STORAGE_QUOTA` warning, run continues without cache; cancel
 * during processing → back to pick without an error. None of these needs the shipped models.
 */
import { expect, test } from '@playwright/test';

import { pickFiles, RUN_TIMEOUT_MS, runToReview } from './fixtures/app';
import { writeNonMedia, writeSyntheticTrip } from './fixtures/syntheticTrip';

const warning = (code: string) => `[data-testid="warning"][data-code="${code}"]`;

test.describe('errors and degradation', () => {
  test.describe.configure({ timeout: 2 * RUN_TIMEOUT_MS });

  test('shows the blocking E_NO_VALID_MEDIA error when no photo or video is picked', async ({
    page,
  }) => {
    await page.goto('/');
    await pickFiles(page, writeNonMedia());

    await page.getByTestId('start').click();

    const blocking = page.getByTestId('error-blocking');
    await expect(blocking).toHaveAttribute('data-code', 'E_NO_VALID_MEDIA', {
      timeout: RUN_TIMEOUT_MS,
    });
    await expect(blocking).toContainText('Нет подходящих фото и видео');
    await blocking.getByTestId('restart').click();
    await expect(page.getByTestId('screen-pick')).toBeVisible();
  });

  test('completes the run with the degraded-model warning when the models cannot load', async ({
    page,
  }) => {
    // prd §4 E_MODEL_LOAD_FAILED: a warning, not a failure (reels-conventions §3).
    await page.route('**/models/**', (route) => route.abort());
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);

    await runToReview(page, trip.files);

    await expect(page.locator(warning('E_MODEL_LOAD_FAILED')).first()).toBeVisible();
    await expect(page.locator(warning('E_MODEL_LOAD_FAILED'))).toContainText([
      'ИИ-модель недоступна — отбор будет проще',
    ]);
    await expect(page.getByTestId('error-blocking')).toHaveCount(0);
    await expect(page.getByTestId('review-chapters')).toHaveAttribute('data-count', '2');
  });

  test('completes the run with the storage warning when IndexedDB is out of quota', async ({
    page,
  }) => {
    // prd 3.9.3: quota exceeded → E_STORAGE_QUOTA warning, continue without caching.
    await page.addInitScript(() => {
      const quota = (): never => {
        throw new DOMException('Quota exceeded (E2E stub)', 'QuotaExceededError');
      };
      IDBObjectStore.prototype.put = quota;
      IDBObjectStore.prototype.add = quota;
    });
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);

    await runToReview(page, trip.files);

    const quota = page.locator(warning('E_STORAGE_QUOTA'));
    await expect(quota).toHaveCount(1);
    await expect(quota).toContainText('Не хватает места для кэша — повторный анализ будет дольше');
    await expect(page.getByTestId('error-blocking')).toHaveCount(0);
  });

  test('returns to the pick screen without an error when processing is cancelled', async ({
    page,
  }) => {
    // prd 3.13: cancel aborts the run (workers terminated) → E_CANCELLED is silent.
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);
    await pickFiles(page, trip.files);
    await page.getByTestId('start').click();
    await expect(page.getByTestId('screen-processing')).toBeVisible();

    await page.getByTestId('cancel').click();

    await expect(page.getByTestId('screen-pick')).toBeVisible();
    await expect(page.getByTestId('error-blocking')).toHaveCount(0);
    // A late result of the cancelled run must not navigate away: start again and finish.
    await runToReview(page, trip.files);
    await expect(page.getByTestId('error-blocking')).toHaveCount(0);
  });
});
