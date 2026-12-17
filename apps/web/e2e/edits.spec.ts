/**
 * Review edits persist across a reload (prd 2.3, 3.9.2, 3.11.2): reorder, remove, replace, cover,
 * rename and «Не сохранять» in the carousel editor («Изменить», prd 3.22.6.4) are stored per trip
 * key and restored when the same files are picked again. «Добавить фото» (prd 3.19): adds from the
 * alternates, another chapter and the excluded bin, removes an added slide, and the save carries
 * every slide. Auto-enhance (prd 3.20.5, 3.20.7; parked behind `FEATURES.autoEnhance`): trip /
 * carousel / photo switches, the strength survives a reload, «До/после» never persists. Needs the
 * shipped models (the re-pick must hit the same cache tag).
 */
import { expect, type Locator, type Page, test } from '@playwright/test';

import {
  MODELS_INSTALLED,
  NO_MODELS_REASON,
  openEditor,
  row,
  rowKeys,
  RUN_TIMEOUT_MS,
  runToReview,
  saveAllZip,
  slideIds,
  storedOverrides,
} from './fixtures/app';
import { writeSyntheticTrip } from './fixtures/syntheticTrip';
import { FEATURES } from '../src/app/features';

const TITLE = 'Набережная E2E';

/** Slide count of the open editor. */
async function editorCount(editor: Locator): Promise<number> {
  return Number(await editor.getByTestId('carousel').getAttribute('data-count'));
}

/** Clicks «Добавить» of `candidate` and waits until the photo is the last slide of `editor`. */
async function addAndExpectLast(editor: Locator, candidate: Locator): Promise<string> {
  const id = (await candidate.getAttribute('data-item-id')) ?? '';
  const before = await editorCount(editor);
  await candidate.getByTestId('add-candidate-add').click();
  await expect(editor.getByTestId('carousel')).toHaveAttribute('data-count', String(before + 1));
  await expect(editor.getByTestId('slide').last()).toHaveAttribute('data-item-id', id);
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

/** Key of the first carousel of the first day group (selected when the review opens). */
async function firstDayKey(page: Page): Promise<string> {
  const [key] = await rowKeys(page);
  if (key === undefined) throw new Error('no carousel in the first day group');
  return key;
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
    const key = await firstDayKey(page);
    const editor = await openEditor(page, key);
    const initial = await slideIds(editor);
    expect(initial.length).toBeGreaterThanOrEqual(3); // variable length, ≥ 3 slides (prd 3.16.5)

    // Reorder: move the first slide right.
    await editor.getByTestId('slide-right').first().click();
    await expect.poll(() => slideIds(editor)).not.toEqual(initial);
    // Remove the last slide.
    await editor.getByTestId('slide-remove').last().click();
    await expect(editor.getByTestId('carousel')).toHaveAttribute(
      'data-count',
      String(initial.length - 1),
    );
    // Replace the first slide with an alternate, when the chapter has one.
    await editor.getByTestId('slide-replace').first().click();
    const drawer = page.getByTestId('alternates-drawer');
    await expect(drawer).toBeVisible();
    await page.mouse.click(5, 5);
    await expect(drawer).toHaveCount(0);
    await editor.getByTestId('slide-replace').first().click();
    const choices = drawer.getByTestId('alternate-choose');
    if ((await choices.count()) > 0) await choices.first().click();
    else await drawer.getByTestId('alternates-close').click();
    await expect(drawer).toHaveCount(0);
    // Cover: make the second slide the cover.
    await editor.getByTestId('slide-cover').nth(1).click();
    // Rename (commits on Enter) and «Не сохранять» (prd 3.22.6.8: dimmed, no number).
    await editor.getByTestId('chapter-title').fill(TITLE);
    await editor.getByTestId('chapter-title').press('Enter');
    await expect(row(page, key).getByTestId('row-title')).toHaveText(TITLE);
    await editor.getByTestId('exclude-from-export').check();
    await expect(row(page, key)).toHaveAttribute('data-number', '');
    await expect(row(page, key).getByTestId('row-not-saved')).toBeVisible();
    const edited = await slideIds(editor);
    const cover = await editor
      .locator('[data-testid="slide"]:has([data-testid="slide-cover-badge"])')
      .getAttribute('data-item-id');
    // The last edit (exclude from export) is saved once the stored record carries it.
    await expect.poll(() => storedOverrides(page)).toContain(TITLE);
    await expect.poll(() => storedOverrides(page)).toContain('excludedFromExport":true');

    await page.reload();
    await runToReview(page, trip.files);

    await expect(row(page, key).getByTestId('row-title')).toHaveText(TITLE);
    const restored = await openEditor(page, key);
    await expect(restored.getByTestId('chapter-title')).toHaveValue(TITLE);
    await expect(restored.getByTestId('exclude-from-export')).toBeChecked();
    expect(await slideIds(restored)).toEqual(edited);
    await expect(
      restored.locator('[data-testid="slide"]:has([data-testid="slide-cover-badge"])'),
    ).toHaveAttribute('data-item-id', cover ?? '');
  });

  test('adds photos from the alternates, another chapter and the excluded bin', async ({
    page,
  }) => {
    // prd 3.19.3–5: picker tabs, add (kept / other chapter / restore), remove an added slide, save
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);
    await runToReview(page, trip.files);
    const key = await firstDayKey(page);
    const editor = await openEditor(page, key);
    const initial = await editorCount(editor);

    await editor.getByTestId('carousel-add').click();
    const drawer = page.getByTestId('add-drawer');
    await expect(drawer).toBeVisible();
    // A click inside keeps the picker open, a click on the dimmed backdrop closes it.
    await drawer.getByTestId('add-counter').click();
    await expect(drawer).toBeVisible();
    await page.mouse.click(5, 5);
    await expect(drawer).toHaveCount(0);
    await editor.getByTestId('carousel-add').click();
    await expect(drawer.getByTestId('add-tab-alternates')).toHaveAttribute('aria-selected', 'true');
    await expect(drawer.getByTestId('add-counter')).toHaveAttribute('data-count', String(initial));
    // «Запасные»: add the first alternate (the synthetic trip leaves alternates); it leaves the list.
    const alternate = drawer.getByTestId('add-candidate').first();
    await expect(alternate).toBeVisible();
    const id = await addAndExpectLast(editor, alternate);
    await expect(drawer.locator(`[data-testid="add-candidate"][data-item-id="${id}"]`)).toHaveCount(
      0,
    );
    // «Все фото поездки»: a photo of the second chapter, then the excluded dark frame (restored).
    await drawer.getByTestId('add-tab-all').click();
    await expect(drawer.getByTestId('add-tab-all')).toHaveAttribute('aria-selected', 'true');
    const otherChapter = drawer.locator('[data-testid="add-group"][data-kind="chapter"]').nth(1);
    const otherId = await addAndExpectLast(
      editor,
      otherChapter.getByTestId('add-candidate').first(),
    );
    // Focus moves to the next «Добавить» button (the added tile is gone).
    await expect(drawer.locator('[data-testid="add-candidate-add"]:focus')).toHaveCount(1);
    const dark = drawer.locator(
      `[data-testid="add-group"][data-kind="excluded"] [data-testid="add-candidate"][data-item-id^="${trip.dark}:"]`,
    );
    await expect(dark.getByTestId('add-candidate-badge')).toBeVisible();
    const darkId = await addAndExpectLast(editor, dark);
    await expect(dark).toHaveCount(0);
    const count = await editorCount(editor);
    await expect(drawer.getByTestId('add-counter')).toHaveAttribute('data-count', String(count));
    await drawer.getByTestId('add-close').click();
    await expect(drawer).toHaveCount(0);
    expect(await slideIds(editor)).toContain(otherId);

    // Remove an added slide: it leaves the carousel.
    await editor
      .locator(`[data-testid="slide"][data-item-id="${darkId}"]`)
      .getByTestId('slide-remove')
      .click();
    await expect(editor.getByTestId('carousel')).toHaveAttribute('data-count', String(count - 1));
    await expect.poll(() => storedOverrides(page)).toContain('"added"');

    // The save renders the applied plan: one JPEG per slide of every carousel.
    const { root, entries, slides } = await saveAllZip(page);
    // prd 3.22.7.3: <TripName>/<NN title>/NN.jpg, slides only; the edited carousel has count − 1
    expect(entries.filter((e) => /^[^/]+\/\d{2,} [^/]+\/\d{2,}\.jpg$/.test(e.name))).toHaveLength(
      slides,
    );
    expect(entries.every((e) => e.name.startsWith(`${root}/`))).toBe(true);
    const number = (await row(page, key).getAttribute('data-number')) ?? '';
    expect(entries.filter((e) => e.name.split('/')[1]?.startsWith(`${number} `))).toHaveLength(
      count - 1,
    );
  });

  test('switches the auto-enhance and keeps the strength after a reload', async ({ page }) => {
    test.skip(!FEATURES.autoEnhance, 'auto-enhance parked (FEATURES.autoEnhance, prd 3.20)');
    // prd 3.20.5 switches + strength, prd 3.20.7 UI (controls inside the carousel editor, 3.22.10)
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);
    await runToReview(page, trip.files);
    const key = await firstDayKey(page);
    const editor = await openEditor(page, key);
    const tripSwitch = editor.getByTestId('trip-enhance');
    const carouselSwitch = editor.getByTestId('carousel-enhance');
    const firstSlideSwitch = editor.getByTestId('slide-enhance').first();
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
    await expect(editor.locator('[data-testid="slide-enhance"][data-on="false"]')).toHaveCount(0);

    // Strength 50 %: written (debounced) as 0.5, the enhance switches are gone.
    const slider = editor.getByTestId('enhance-strength');
    await slider.fill('50');
    await expect(slider).toHaveAttribute('aria-valuetext', '50 %');
    await expect.poll(() => storedOverrides(page)).toContain('"strength":0.5');
    const stored = await storedOverrides(page);
    expect(stored).not.toContain('"carousels":{"');
    expect(stored).not.toContain('"items"');

    // «До/после» of the carousel (mouse and Space): identity renders while held, nothing stored.
    const beforeAfter = editor.getByTestId('carousel-before-after');
    await holdWithMouse(page, beforeAfter, async () => {
      await expect(editor.getByTestId('slide-open').first()).toHaveAttribute('data-before', 'true');
      await expect(editor.getByTestId('slide-canvas-before').first()).toHaveAttribute(
        'data-state',
        'ready',
      );
    });
    await expect(editor.getByTestId('slide-open').first()).toHaveAttribute('data-before', 'false');
    await beforeAfter.focus();
    await page.keyboard.down(' ');
    await expect(beforeAfter).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.up(' ');
    await expect(beforeAfter).toHaveAttribute('aria-pressed', 'false');
    // A pointer-less click (screen reader, Enter) toggles the hold instead.
    await page.keyboard.press('Enter');
    await expect(beforeAfter).toHaveAttribute('aria-pressed', 'true');
    await expect(editor.getByTestId('slide-open').first()).toHaveAttribute('data-before', 'true');
    await page.keyboard.press('Enter');
    await expect(beforeAfter).toHaveAttribute('aria-pressed', 'false');

    // The slides viewer shows the enhanced slide colour; «До/после» there too; photo switch.
    await editor.getByTestId('slide-open').first().click();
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
    // Other viewers (the «Добавить фото» picker) show the plain original.
    await editor.getByTestId('carousel-add').click();
    await page.getByTestId('add-drawer').getByTestId('add-candidate-open').first().click();
    await expect(canvas).toHaveAttribute('data-render', 'plain');
    await expect(page.getByTestId('viewer-before-after')).toHaveCount(0);
    await page.getByTestId('viewer-close').click();
    await page.getByTestId('add-close').click();
    expect(await storedOverrides(page)).toBe(stored);

    await page.reload();
    await runToReview(page, trip.files);

    const reopened = await openEditor(page, key);
    await expect(reopened.getByTestId('enhance-strength')).toHaveValue('50');
    await expect(reopened.getByTestId('trip-enhance')).toBeChecked();
    await expect(reopened.getByTestId('carousel-before-after')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });
});
