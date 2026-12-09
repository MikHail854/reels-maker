/**
 * Happy path (T21): pick a synthetic trip → processing → review (chapters + «Итоги поездки») →
 * export ZIP → parse the download: one 1080×1350 JPEG per slide, no EXIF/APP1 (prd 3.12), the kept
 * originals byte-identical under `<TripName>/originals/` (prd 3.17.2, default on), and no request
 * leaves the origin. Also the excluded bin + restore (prd 3.11.3).
 *
 * Needs the shipped models (git-ignored); skipped without them — the degraded path is covered by
 * errors.spec.ts.
 */
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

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
 * prd 3.17.2: the ZIP (one part for this small trip) holds the kept originals under
 * `<TripName>/originals/NN_<chapter>/<fileName>`, byte for byte equal to the picked files.
 */
async function expectOriginals(
  entries: ReadonlyArray<ZipEntry>,
  root: string,
  files: ReadonlyArray<string>,
): Promise<void> {
  const originals = entries.filter((e) => e.name.startsWith(`${root}/originals/`));
  expect(originals.length).toBeGreaterThan(0);
  expect(entries).toHaveLength(
    originals.length + entries.filter((e) => e.name.startsWith(`${root}/carousels/`)).length,
  );
  const sources = new Map(files.map((path) => [basename(path), path]));
  for (const entry of originals) {
    const [top, folder, chapter, name, ...rest] = entry.name.split('/');
    expect({ top, folder, rest }).toEqual({ top: root, folder: 'originals', rest: [] });
    expect(chapter).toMatch(/^\d{2}_./);
    const source = sources.get(name ?? '');
    expect(source, entry.name).toBeDefined();
    expect(Buffer.compare(entry.data, await readFile(source ?? '')), entry.name).toBe(0);
  }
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

    await page.getByTestId('nav-export').click();
    await expect(page.getByTestId('export-dialog')).toBeVisible();
    const slides = Number(
      await page.getByTestId('export-summary-slides').getAttribute('data-count'),
    );
    expect(slides).toBeGreaterThanOrEqual(9); // ≥ 3 carousels × ≥ 3 slides each (prd 3.16.5)
    const downloading = page.waitForEvent('download');
    await page.getByTestId('export-start').click();
    const download = await downloading;
    await expect(page.getByTestId('export-done')).toBeVisible({ timeout: RUN_TIMEOUT_MS });
    const zip = await readFile(await download.path());

    // prd 3.12: slides 1080×1350 JPEG, metadata stripped (no APP1 = EXIF/XMP), ZIP store.
    expect(download.suggestedFilename()).toMatch(/\.zip$/);
    const root = download.suggestedFilename().replace(/\.zip$/, '');
    const entries = readStoredZip(zip);
    const jpegs = entries.filter((e) => e.name.startsWith(`${root}/carousels/`));
    expect(jpegs).toHaveLength(slides);
    for (const entry of jpegs) {
      const info = jpegInfo(entry.data);
      expect({ name: entry.name, w: info.widthPx, h: info.heightPx }).toEqual({
        name: entry.name,
        w: 1080,
        h: 1350,
      });
      expect(info.appMarkers, entry.name).not.toContain(0xe1);
    }
    await expectOriginals(entries, root, trip.files);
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
