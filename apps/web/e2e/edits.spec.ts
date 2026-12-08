/**
 * Review edits persist across a reload (prd 2.3, 3.9.2, 3.11.2): reorder, remove, replace, cover,
 * rename and "exclude from export" are stored per trip key and restored when the same files are
 * picked again. «Добавить фото» (prd 3.19): adds from the alternates, another chapter and the
 * excluded bin, removes an added slide, and the export carries every slide. Needs the shipped
 * models (the re-pick must hit the same cache tag).
 */
import { readFile } from 'node:fs/promises';

import { expect, type Locator, type Page, test } from '@playwright/test';

import {
  MODELS_INSTALLED,
  NO_MODELS_REASON,
  RUN_TIMEOUT_MS,
  runToReview,
  slideIds,
  storedOverrides,
} from './fixtures/app';
import { writeSyntheticTrip } from './fixtures/syntheticTrip';
import { readStoredZip } from './fixtures/zip';

const TITLE = 'Набережная E2E';

/** Sum of the slide counts of every carousel on the review screen. */
async function totalSlides(page: Page): Promise<number> {
  const counts = await page
    .getByTestId('carousel')
    .evaluateAll((list) => list.map((c) => Number(c.getAttribute('data-count'))));
  return counts.reduce((a, b) => a + b, 0);
}

/** Clicks «Добавить» of `candidate` and waits until the photo is the last slide of `chapter`. */
async function addAndExpectLast(chapter: Locator, candidate: Locator): Promise<string> {
  const id = (await candidate.getAttribute('data-item-id')) ?? '';
  const before = Number(await chapter.getByTestId('carousel').getAttribute('data-count'));
  await candidate.getByTestId('add-candidate-add').click();
  await expect(chapter.getByTestId('carousel')).toHaveAttribute('data-count', String(before + 1));
  await expect(chapter.getByTestId('slide').last()).toHaveAttribute('data-item-id', id);
  return id;
}

test.describe('review edits', () => {
  test.skip(!MODELS_INSTALLED, NO_MODELS_REASON);
  test.describe.configure({ timeout: 3 * RUN_TIMEOUT_MS });

  test('restores every carousel edit when the same files are picked after a reload', async ({
    page,
  }) => {
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);
    await runToReview(page, trip.files);
    const chapter = page.getByTestId('chapter-card').first();
    const carouselIndex = 1; // carousel 0 is «Итоги поездки» (summary card comes first)
    await expect(page.getByTestId('summary-card')).toBeVisible();
    const initial = await slideIds(page, carouselIndex);
    expect(initial.length).toBeGreaterThanOrEqual(3); // variable length, ≥ 3 slides (prd 3.16.5)

    // Reorder: move the first slide right.
    await chapter.getByTestId('slide-right').first().click();
    await expect.poll(() => slideIds(page, carouselIndex)).not.toEqual(initial);
    // Remove the last slide.
    await chapter.getByTestId('slide-remove').last().click();
    await expect(chapter.getByTestId('carousel')).toHaveAttribute(
      'data-count',
      String(initial.length - 1),
    );
    // Replace the first slide with an alternate, when the chapter has one.
    await chapter.getByTestId('slide-replace').first().click();
    const drawer = page.getByTestId('alternates-drawer');
    await expect(drawer).toBeVisible();
    const choices = drawer.getByTestId('alternate-choose');
    if ((await choices.count()) > 0) await choices.first().click();
    else await drawer.getByTestId('alternates-close').click();
    await expect(drawer).toHaveCount(0);
    // Cover: make the second slide the cover.
    await chapter.getByTestId('slide-cover').nth(1).click();
    // Rename (commits on Enter) and exclude the chapter from export.
    await chapter.getByTestId('chapter-title').fill(TITLE);
    await chapter.getByTestId('chapter-title').press('Enter');
    await chapter.getByTestId('exclude-from-export').check();
    const edited = await slideIds(page, carouselIndex);
    const cover = await chapter
      .locator('[data-testid="slide"]:has([data-testid="slide-cover-badge"])')
      .getAttribute('data-item-id');
    // The last edit (exclude from export) is saved once the stored record carries it.
    await expect.poll(() => storedOverrides(page)).toContain(TITLE);
    await expect.poll(() => storedOverrides(page)).toContain('excludedFromExport":true');

    await page.reload();
    await runToReview(page, trip.files);

    const restored = page.getByTestId('chapter-card').first();
    await expect(restored.getByTestId('chapter-title')).toHaveValue(TITLE);
    await expect(restored.getByTestId('exclude-from-export')).toBeChecked();
    expect(await slideIds(page, carouselIndex)).toEqual(edited);
    await expect(
      restored.locator('[data-testid="slide"]:has([data-testid="slide-cover-badge"])'),
    ).toHaveAttribute('data-item-id', cover ?? '');
  });

  test('adds photos from the alternates, another chapter and the excluded bin', async ({
    page,
  }) => {
    // prd 3.19.3–5: picker tabs, add (kept / other chapter / restore), remove an added slide, export
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);
    await runToReview(page, trip.files);
    const chapter = page.getByTestId('chapter-card').first();
    const initial = Number(await chapter.getByTestId('carousel').getAttribute('data-count'));

    await chapter.getByTestId('carousel-add').click();
    const drawer = page.getByTestId('add-drawer');
    await expect(drawer).toBeVisible();
    await expect(drawer.getByTestId('add-tab-alternates')).toHaveAttribute('aria-selected', 'true');
    await expect(drawer.getByTestId('add-counter')).toHaveAttribute('data-count', String(initial));
    // «Запасные»: add the first alternate (the synthetic trip leaves alternates); it leaves the list.
    const alternate = drawer.getByTestId('add-candidate').first();
    await expect(alternate).toBeVisible();
    const id = await addAndExpectLast(chapter, alternate);
    await expect(drawer.locator(`[data-testid="add-candidate"][data-item-id="${id}"]`)).toHaveCount(
      0,
    );
    // «Все фото поездки»: a photo of the second chapter, then the excluded dark frame (restored).
    await drawer.getByTestId('add-tab-all').click();
    await expect(drawer.getByTestId('add-tab-all')).toHaveAttribute('aria-selected', 'true');
    const otherChapter = drawer.locator('[data-testid="add-group"][data-kind="chapter"]').nth(1);
    const otherId = await addAndExpectLast(
      chapter,
      otherChapter.getByTestId('add-candidate').first(),
    );
    // Focus moves to the next «Добавить» button (the added tile is gone).
    await expect(drawer.locator('[data-testid="add-candidate-add"]:focus')).toHaveCount(1);
    const dark = drawer.locator(
      `[data-testid="add-group"][data-kind="excluded"] [data-testid="add-candidate"][data-item-id^="${trip.dark}:"]`,
    );
    await expect(dark.getByTestId('add-candidate-badge')).toBeVisible();
    const darkId = await addAndExpectLast(chapter, dark);
    await expect(dark).toHaveCount(0);
    const count = Number(await chapter.getByTestId('carousel').getAttribute('data-count'));
    await expect(drawer.getByTestId('add-counter')).toHaveAttribute('data-count', String(count));
    await drawer.getByTestId('add-close').click();
    await expect(drawer).toHaveCount(0);
    expect(await slideIds(page, 1)).toContain(otherId);

    // Remove an added slide: it leaves the carousel.
    await chapter
      .locator(`[data-testid="slide"][data-item-id="${darkId}"]`)
      .getByTestId('slide-remove')
      .click();
    await expect(chapter.getByTestId('carousel')).toHaveAttribute('data-count', String(count - 1));
    await expect.poll(() => storedOverrides(page)).toContain('"added"');

    // Export renders the applied plan: one JPEG per slide of every carousel.
    const slides = await totalSlides(page);
    await page.getByTestId('nav-export').click();
    await expect(page.getByTestId('export-summary-slides')).toHaveAttribute(
      'data-count',
      String(slides),
    );
    const downloading = page.waitForEvent('download');
    await page.getByTestId('export-start').click();
    const download = await downloading;
    await expect(page.getByTestId('export-done')).toBeVisible({ timeout: RUN_TIMEOUT_MS });
    const root = download.suggestedFilename().replace(/\.zip$/, '');
    const entries = readStoredZip(await readFile(await download.path()));
    expect(entries.filter((e) => e.name.startsWith(`${root}/carousels/`))).toHaveLength(slides);
  });
});
