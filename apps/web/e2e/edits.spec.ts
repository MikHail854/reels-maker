/**
 * Review edits persist across a reload (prd 2.3, 3.9.2, 3.11.2): reorder, remove, replace, cover,
 * rename and "exclude from export" are stored per trip key and restored when the same files are
 * picked again. «Добавить фото» (prd 3.19): adds from the alternates, another chapter and the
 * excluded bin, removes an added slide, and the export carries every slide. Auto-enhance (prd
 * 3.20.5, 3.20.7): trip / carousel / photo switches, the strength survives a reload, «До/после»
 * never persists. Needs the shipped models (the re-pick must hit the same cache tag).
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
import { FEATURES } from '../src/app/features';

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

/** Holds `button` with the mouse while `during` runs, then releases it. */
async function holdWithMouse(page: Page, button: Locator, during: () => Promise<void>) {
  await button.scrollIntoViewIfNeeded();
  const box = await button.boundingBox();
  if (box === null) throw new Error('hold button is not visible');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await during();
  await page.mouse.up();
  await expect(button).toHaveAttribute('aria-pressed', 'false');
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
    // prd 3.22.7.3: <TripName>/<NN title>/NN.jpg, slides only
    expect(entries.filter((e) => /^[^/]+\/\d{2,} [^/]+\/\d{2,}\.jpg$/.test(e.name))).toHaveLength(
      slides,
    );
    expect(entries.every((e) => e.name.startsWith(`${root}/`))).toBe(true);
  });

  test('switches the auto-enhance and keeps the strength after a reload', async ({ page }) => {
    test.skip(!FEATURES.autoEnhance, 'auto-enhance parked (FEATURES.autoEnhance, prd 3.20)');
    // prd 3.20.5 switches + strength, prd 3.20.7 UI
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);
    await runToReview(page, trip.files);
    const tripSwitch = page.getByTestId('trip-enhance');
    const chapter = page.getByTestId('chapter-card').first();
    const carouselSwitch = chapter.getByTestId('carousel-enhance');
    const firstSlideSwitch = chapter.getByTestId('slide-enhance').first();
    await expect(tripSwitch).toBeChecked();
    await expect(carouselSwitch).toBeChecked();
    await expect(firstSlideSwitch).toHaveAttribute('data-on', 'true');

    // Trip off: every carousel and photo follows.
    await tripSwitch.uncheck();
    await expect(carouselSwitch).not.toBeChecked();
    await expect(firstSlideSwitch).toHaveAttribute('data-on', 'false');
    await expect.poll(() => storedOverrides(page)).toContain('"enabled":false');
    // Carousel on inside a trip that is off; then one photo off.
    await carouselSwitch.check();
    await expect(firstSlideSwitch).toHaveAttribute('data-on', 'true');
    await firstSlideSwitch.click();
    await expect(firstSlideSwitch).toHaveAttribute('data-on', 'false');
    await expect.poll(() => storedOverrides(page)).toContain('"items"');
    // Carousel switch clears the photo switches of its slides.
    await carouselSwitch.uncheck();
    await carouselSwitch.check();
    await expect(firstSlideSwitch).toHaveAttribute('data-on', 'true');
    // Trip switch clears every carousel and photo switch.
    await tripSwitch.check();
    await expect(carouselSwitch).toBeChecked();
    await expect(chapter.locator('[data-testid="slide-enhance"][data-on="false"]')).toHaveCount(0);

    // Strength 50 %: written (debounced) as 0.5, the enhance switches are gone.
    const slider = page.getByTestId('enhance-strength');
    await slider.fill('50');
    await expect(slider).toHaveAttribute('aria-valuetext', '50 %');
    await expect.poll(() => storedOverrides(page)).toContain('"strength":0.5');
    const stored = await storedOverrides(page);
    expect(stored).not.toContain('"carousels":{"');
    expect(stored).not.toContain('"items"');

    // «До/после» of the carousel (mouse and Space): identity renders while held, nothing stored.
    const beforeAfter = chapter.getByTestId('carousel-before-after');
    await holdWithMouse(page, beforeAfter, async () => {
      await expect(chapter.getByTestId('slide-open').first()).toHaveAttribute(
        'data-before',
        'true',
      );
      await expect(chapter.getByTestId('slide-canvas-before').first()).toHaveAttribute(
        'data-state',
        'ready',
      );
    });
    await expect(chapter.getByTestId('slide-open').first()).toHaveAttribute('data-before', 'false');
    await beforeAfter.focus();
    await page.keyboard.down(' ');
    await expect(beforeAfter).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.up(' ');
    await expect(beforeAfter).toHaveAttribute('aria-pressed', 'false');
    // A pointer-less click (screen reader, Enter) toggles the hold instead.
    await page.keyboard.press('Enter');
    await expect(beforeAfter).toHaveAttribute('aria-pressed', 'true');
    await expect(chapter.getByTestId('slide-open').first()).toHaveAttribute('data-before', 'true');
    await page.keyboard.press('Enter');
    await expect(beforeAfter).toHaveAttribute('aria-pressed', 'false');

    // The slides viewer shows the enhanced slide colour; «До/после» there too; photo switch.
    await chapter.getByTestId('slide-open').first().click();
    const canvas = page.getByTestId('viewer-canvas');
    await expect(canvas).toHaveAttribute('data-render', 'enhanced');
    await holdWithMouse(page, page.getByTestId('viewer-before-after'), async () => {
      await expect(canvas).toHaveAttribute('data-render', 'before');
    });
    await expect(canvas).toHaveAttribute('data-render', 'enhanced');
    // Zoomed: the full-resolution renders swap too (the second hold reuses the kept renders).
    await page.getByTestId('viewer-zoom-in').click();
    for (let i = 0; i < 2; i += 1) {
      await holdWithMouse(page, page.getByTestId('viewer-before-after'), async () => {
        await expect(canvas).toHaveAttribute('data-render', 'before');
      });
      await expect(canvas).toHaveAttribute('data-render', 'enhanced');
    }
    const photoSwitch = page.getByTestId('viewer-action-enhance');
    await photoSwitch.click();
    await expect(photoSwitch).toHaveText('Улучшение: выкл');
    await photoSwitch.click();
    await expect(photoSwitch).toHaveText('Улучшение: вкл');
    await page.getByTestId('viewer-close').click();
    // Other viewers show the plain original.
    await chapter.getByTestId('chapter-photos-toggle').click();
    await chapter.getByTestId('photo-open').first().click();
    await expect(canvas).toHaveAttribute('data-render', 'plain');
    await expect(page.getByTestId('viewer-before-after')).toHaveCount(0);
    await page.getByTestId('viewer-close').click();
    expect(await storedOverrides(page)).toBe(stored);

    await page.reload();
    await runToReview(page, trip.files);

    await expect(page.getByTestId('enhance-strength')).toHaveValue('50');
    await expect(page.getByTestId('trip-enhance')).toBeChecked();
    await expect(
      page.getByTestId('chapter-card').first().getByTestId('carousel-before-after'),
    ).toHaveAttribute('aria-pressed', 'false');
  });
});
