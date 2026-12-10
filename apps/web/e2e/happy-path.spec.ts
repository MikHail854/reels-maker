/**
 * Happy path (T21): pick a synthetic trip → processing → review (chapters + «Итоги поездки») →
 * export ZIP → parse the download: one 1080×1350 JPEG per slide, no EXIF/APP1 (prd 3.12), laid out
 * as `<TripName>/<NN title>/NN.jpg` with no originals (prd 3.22.7.3, 3.22.7.5), and no request
 * leaves the origin. Also the excluded bin + restore (prd 3.11.3).
 *
 * Needs the shipped models (git-ignored); skipped without them — the degraded path is covered by
 * errors.spec.ts.
 */
import { readFile } from 'node:fs/promises';

import { expect, test } from '@playwright/test';

import {
  collectForeignRequests,
  MODELS_INSTALLED,
  NO_MODELS_REASON,
  RUN_TIMEOUT_MS,
  runToReview,
} from './fixtures/app';
import { writeSyntheticTrip } from './fixtures/syntheticTrip';
import { jpegInfo, readStoredZip, type ZipEntry } from './fixtures/zip';

/**
 * prd 3.22.7.3: every entry is `<TripName>/<NN title>/NN.jpg` — the summary `00 Итоги поездки`
 * first, no `carousels/` or `originals/` level (prd 3.22.7.5: originals dropped).
 */
function expectSaveLayout(entries: ReadonlyArray<ZipEntry>, root: string): void {
  const folders: string[] = [];
  for (const entry of entries) {
    const [top, folder, file, ...rest] = entry.name.split('/');
    expect({ top, rest }, entry.name).toEqual({ top: root, rest: [] });
    expect(folder, entry.name).toMatch(/^\d{2} ./);
    expect(file, entry.name).toMatch(/^\d{2}\.jpg$/);
    if (folders.at(-1) !== folder) folders.push(folder ?? '');
  }
  expect(folders[0]).toBe('00 Итоги поездки');
  expect(folders).toEqual([...folders].sort());
}

test.describe('happy path', () => {
  test.skip(!MODELS_INSTALLED, NO_MODELS_REASON);
  test.describe.configure({ timeout: 2 * RUN_TIMEOUT_MS });

  test('exports metadata-free 1080×1350 slides of every carousel when the trip is analyzed', async ({
    page,
    context,
    baseURL,
  }) => {
    const foreign = collectForeignRequests(context, baseURL);
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);

    await runToReview(page, trip.files);

    // prd 3.6: two days in two cities → two chapters + the trip summary carousel.
    await expect(page.getByTestId('review-chapters')).toHaveAttribute('data-count', '2');
    await expect(page.getByTestId('summary-card')).toContainText('Итоги поездки');
    await expect(page.getByTestId('chapter-card')).toHaveCount(2);
    await expect(page.getByTestId('error-blocking')).toHaveCount(0);

    await page.getByTestId('save-all').click();
    await expect(page.getByTestId('save-all-dialog')).toBeVisible();
    const slides = Number(
      await page.getByTestId('save-all-summary').getAttribute('data-slides'),
    );
    expect(slides).toBeGreaterThanOrEqual(9); // ≥ 3 carousels × ≥ 3 slides each (prd 3.16.5)
    const downloading = page.waitForEvent('download');
    await page.getByTestId('save-all-start').click();
    const download = await downloading;
    await expect(page.getByTestId('save-all-done')).toBeVisible({ timeout: RUN_TIMEOUT_MS });
    const zip = await readFile(await download.path());

    // prd 3.12: slides 1080×1350 JPEG, metadata stripped (no APP1 = EXIF/XMP), ZIP store.
    expect(download.suggestedFilename()).toMatch(/\.zip$/);
    const root = download.suggestedFilename().replace(/\.zip$/, '');
    const entries = readStoredZip(zip);
    expectSaveLayout(entries, root);
    expect(entries).toHaveLength(slides);
    for (const entry of entries) {
      const info = jpegInfo(entry.data);
      expect({ name: entry.name, w: info.widthPx, h: info.heightPx }).toEqual({
        name: entry.name,
        w: 1080,
        h: 1350,
      });
      expect(info.appMarkers, entry.name).not.toContain(0xe1);
    }
    expect(foreign).toEqual([]);
  });

  test('returns a photo from the excluded bin to its chapter when restored', async ({ page }) => {
    // prd 3.11.3: grouped by reason; restore → regular kept photo of its chapter.
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);
    await runToReview(page, trip.files);
    await page.getByTestId('nav-excluded').click();
    await expect(page.getByTestId('screen-excluded')).toBeVisible();
    const total = Number(await page.getByTestId('excluded-total').getAttribute('data-count'));
    // A uniform black frame is junk «Случайные кадры» (prd 3.3: accidental wins over dark).
    // prd 3.22.9: reasons are listed with counts; one reason is shown at a time.
    const accidental = page.locator('[data-testid="excluded-reason"][data-reason="accidental"]');
    await expect(accidental).toBeVisible();
    await expect(
      page.locator('[data-testid="excluded-reason"][data-reason="exact_duplicate"]'),
    ).toBeVisible();
    await accidental.click();
    await expect(
      page.locator('[data-testid="excluded-group"][data-reason="accidental"]'),
    ).toBeVisible();
    const dark = page.locator(`[data-testid="excluded-item"][data-item-id^="${trip.dark}:"]`);

    await dark.getByTestId('excluded-restore').click();

    await expect(page.getByTestId('excluded-total')).toHaveAttribute(
      'data-count',
      String(total - 1),
    );
    await expect(dark).toHaveCount(0);
    await page.getByTestId('nav-back').click();
    await expect(page.getByTestId('screen-review')).toBeVisible();
    const chapter = page.getByTestId('chapter-card').first();
    await chapter.getByTestId('chapter-photos-toggle').click();
    const ids = await chapter
      .getByTestId('chapter-photos')
      .locator('[data-item-id]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-item-id')));
    expect(ids).toContainEqual(expect.stringMatching(new RegExp(`^${trip.dark}:`)));
  });
});
