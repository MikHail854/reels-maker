/**
 * Review edits persist across a reload (prd 2.3, 3.9.2, 3.11.2): reorder, remove, replace, cover,
 * rename and "exclude from export" are stored per trip key and restored when the same files are
 * picked again. Needs the shipped models (the re-pick must hit the same cache tag).
 */
import { expect, test } from '@playwright/test';

import {
  MODELS_INSTALLED,
  NO_MODELS_REASON,
  RUN_TIMEOUT_MS,
  runToReview,
  slideIds,
  storedOverrides,
} from './fixtures/app';
import { writeSyntheticTrip } from './fixtures/syntheticTrip';

const TITLE = 'Набережная E2E';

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
});
