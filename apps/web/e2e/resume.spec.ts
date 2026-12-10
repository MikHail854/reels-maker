/**
 * Resume from the cache (prd 3.9.1, 3.9.2): a second pick of the same files after a reload reuses
 * the cached features — no analysis worker or model is loaded — and restores the trip's
 * overrides. Needs the shipped models (degraded runs are cached under another model tag).
 */
import { expect, test } from '@playwright/test';

import {
  MODELS_INSTALLED,
  NO_MODELS_REASON,
  openEditor,
  row,
  rowKeys,
  RUN_TIMEOUT_MS,
  runToReview,
  storedOverrides,
} from './fixtures/app';
import { writeSyntheticTrip } from './fixtures/syntheticTrip';

const TITLE = 'Глава из кэша';
/** Requests made only when items are analyzed (analysis workers and models). */
const ANALYSIS_URL = /(metrics|embed|faces)\.worker-[^/]*\.js$|\.onnx(\.part\d+)?$|\.tflite$/;

test.describe('resume', () => {
  test.skip(!MODELS_INSTALLED, NO_MODELS_REASON);
  test.describe.configure({ timeout: 3 * RUN_TIMEOUT_MS });

  test('reuses cached features and restores overrides when the same files are picked again', async ({
    page,
  }) => {
    const analysisRequests: string[] = [];
    page.context().on('request', (request) => {
      if (ANALYSIS_URL.test(new URL(request.url()).pathname)) analysisRequests.push(request.url());
    });
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);
    await runToReview(page, trip.files);
    const [key = ''] = await rowKeys(page);
    const title = (await openEditor(page, key)).getByTestId('chapter-title');
    await title.fill(TITLE);
    await title.press('Enter');
    await expect.poll(() => storedOverrides(page)).toContain(TITLE);
    expect(analysisRequests.length).toBeGreaterThan(0); // the first run analyzed
    analysisRequests.length = 0;
    await page.reload();

    await runToReview(page, trip.files);

    expect(analysisRequests).toEqual([]);
    await expect(row(page, key).getByTestId('row-title')).toHaveText(TITLE);
    await expect(page.getByTestId('review-chapters')).toHaveAttribute('data-count', '2');
  });
});
