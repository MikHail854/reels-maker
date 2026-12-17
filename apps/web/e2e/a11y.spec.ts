/**
 * Accessibility (prd 3.22.12, 3.22.1; T66): axe-core (WCAG 2.1 A/AA rules) finds no serious or
 * critical violation on Pick, Processing, Review in both themes (with the undo / redo header
 * buttons, prd 3.24.1.6; also with a strip «×» shown, prd 3.22.13.5), the trip settings popover
 * in both themes, the carousel editor, the «Добавить фото» picker, the save-all dialog, a row after its
 * download («Скачать снова», prd 3.24.2.2) and Excluded.
 * Runs without the shipped models: the model requests fail, so the run completes degraded
 * (`E_MODEL_LOAD_FAILED` warning, prd §4) and the screens are the same.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';

import {
  openEditor,
  pickFiles,
  row,
  rowKeys,
  RUN_TIMEOUT_MS,
  openFirstDay,
  runToAllCarousels,
} from './fixtures/app';
import { writeSyntheticTrip } from './fixtures/syntheticTrip';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/** Serious / critical axe violations of the page (rule id + first offending nodes). */
async function seriousViolations(page: Page): Promise<ReadonlyArray<string>> {
  const result = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  return result.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map(
      (v) =>
        `${v.id}: ${v.nodes
          .slice(0, 3)
          .map((n) => n.target.join(' '))
          .join(' | ')}`,
    );
}

async function expectAccessible(page: Page, where: string): Promise<void> {
  await settled(page);
  expect(await seriousViolations(page), where).toEqual([]);
}

/** Switches the theme with the header toggle (the default follows the system scheme). */
async function useTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  const toggle = page.getByTestId('theme-toggle');
  if ((await toggle.getAttribute('data-theme-current')) !== theme) {
    await toggle.click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  }
  await expect(toggle).toHaveAttribute('data-theme-current', theme);
  await settled(page);
}

/**
 * Waits for running CSS transitions (`transition-colors` after a theme switch); endless CSS
 * animations (progress, spinners) are not waited for.
 */
async function settled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const transitions = document.getAnimations().filter((a) => a instanceof CSSTransition);
    await Promise.all(transitions.map((a) => a.finished.catch(() => undefined)));
  });
}

test.describe('accessibility (axe)', () => {
  test.describe.configure({ timeout: 2 * RUN_TIMEOUT_MS });

  test('has no serious violations on the pick screen in both themes', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('screen-pick')).toBeVisible();

    await useTheme(page, 'light');
    await expectAccessible(page, 'pick, light');
    await useTheme(page, 'dark');
    await expectAccessible(page, 'pick, dark');
  });

  test('has no serious violations on the about screen in both themes', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('nav-about').click();
    await expect(page.getByTestId('screen-about')).toBeVisible();

    await useTheme(page, 'light');
    await expectAccessible(page, 'about, light');
    await useTheme(page, 'dark');
    await expectAccessible(page, 'about, dark');
  });

  test('opens the legal pages from the about screen without serious violations', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByTestId('nav-about').click();
    for (const [index, id] of (['privacy', 'terms'] as const).entries()) {
      await page.getByTestId('page-links').getByRole('link').nth(index).click();
      await expect(page.getByTestId(`legal-${id}`)).toBeVisible();

      await useTheme(page, 'light');
      await expectAccessible(page, `${id}, light`);
      await useTheme(page, 'dark');
      await expectAccessible(page, `${id}, dark`);
    }
  });

  test('serves the licence file linked from the about screen and its notices', async ({
    page,
    request,
  }) => {
    await page.goto('/');
    await page.getByTestId('nav-about').click();
    const href = await page
      .getByTestId('about-licenses')
      .getByRole('link')
      .first()
      .getAttribute('href');

    expect(href).toBe('/licenses/third-party.txt');
    for (const name of [
      'third-party.txt',
      'mediapipe-NOTICE.txt',
      'onnxruntime-ThirdPartyNotices.txt',
    ]) {
      const response = await request.get(`/licenses/${name}`);
      expect(response.headers()['content-type'], name).toContain('text/plain');
    }
  });

  test('has no serious violations on the pick screen with selected sources', async ({ page }) => {
    // prd 3.27.2: the source list with its remove buttons
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);
    await pickFiles(page, trip.files);
    await expect(page.getByTestId('pick-source')).toHaveCount(1);

    await useTheme(page, 'light');
    await expectAccessible(page, 'pick with sources, light');
    await useTheme(page, 'dark');
    await expectAccessible(page, 'pick with sources, dark');
  });

  test('has no serious violations on the processing screen', async ({ page }) => {
    // The model requests never answer, so the run stays on the processing screen.
    await page.route('**/models/**', () => undefined);
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);
    await pickFiles(page, trip.files);
    await page.getByTestId('start').click();
    await expect(page.getByTestId('screen-processing')).toBeVisible();

    await useTheme(page, 'light');
    await expectAccessible(page, 'processing, light');
    await useTheme(page, 'dark');
    await expectAccessible(page, 'processing, dark');
  });

  test('has no serious violations on the review screens and dialogs in both themes', async ({
    page,
  }) => {
    await page.route('**/models/**', (route) => route.abort());
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);
    await runToAllCarousels(page, trip.files);
    for (const theme of ['light', 'dark'] as const) {
      await useTheme(page, theme);
      await expectAccessible(page, `all carousels, ${theme}`); // prd 3.22.6.4: the view on open
    }
    await openFirstDay(page);
    const [key = ''] = await rowKeys(page);
    await expect(page.getByTestId('slide-canvas').first()).toHaveAttribute('data-state', 'ready', {
      timeout: 30_000,
    });

    // prd 3.24.1.6: one edit → «Отменить» enabled, «Повторить» disabled in the header
    await page
      .getByTestId('format-selector')
      .getByRole('button', { name: '1:1', exact: true })
      .click();
    await expect(page.getByTestId('history-undo')).not.toHaveAttribute('aria-disabled');
    await expect(page.getByTestId('history-redo')).toHaveAttribute('aria-disabled', 'true');

    for (const theme of ['light', 'dark'] as const) {
      await useTheme(page, theme);
      await expectAccessible(page, `review, ${theme}`);

      // prd 3.22.13.5: the tile «×» buttons (shown on keyboard focus within the tile)
      const remove = row(page, key).getByTestId('row-slide-remove').first();
      await remove.focus();
      await expect(remove).toHaveCSS('opacity', '1');
      await expectAccessible(page, `review with «×», ${theme}`);

      await page.locator('[data-testid="trip-settings"]:visible').click();
      await expect(page.getByTestId('trip-settings-popover')).toBeVisible();
      await expectAccessible(page, `trip settings popover, ${theme}`);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('trip-settings-popover')).toHaveCount(0);

      const editor = await openEditor(page, key);
      await expectAccessible(page, `carousel editor, ${theme}`);
      await editor.getByTestId('carousel-add').click();
      await expect(page.getByTestId('add-drawer')).toBeVisible();
      await expectAccessible(page, `«Добавить фото», ${theme}`);
      await page.getByTestId('add-close').click();
      await page.getByTestId('row-edit').first().click();

      await page.getByTestId('save-all').click();
      await expect(page.getByTestId('save-all-dialog')).toBeVisible();
      await expectAccessible(page, `save-all dialog, ${theme}`);
      await page.getByTestId('save-all-dismiss').click();

      // prd 3.24.2.2: the row after a per-carousel download («Скачать снова»)
      const downloading = page.waitForEvent('download');
      await row(page, key).getByTestId('row-save').click();
      await (await downloading).delete();
      await expect(row(page, key).getByTestId('row-save-again')).toBeVisible();
      await expectAccessible(page, `review after a carousel download, ${theme}`);

      await page.getByTestId('nav-excluded').click();
      await expect(page.getByTestId('screen-excluded')).toBeVisible();
      await expectAccessible(page, `excluded, ${theme}`);
      await page.getByTestId('nav-back').click();
      await expect(page.getByTestId('screen-review')).toBeVisible();
    }
  });
});
