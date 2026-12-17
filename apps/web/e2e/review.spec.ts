/**
 * Review redesign (prd 3.22.12 acceptance, T66): reorder carousels of a day group with a real
 * pointer drag and Alt+↑ (prd 3.22.6.6) — the publication numbers and the saved folder numbers
 * follow; the «Формат» switch changes the preview aspect and the saved JPEG sizes (prd 3.22.3);
 * «Скопировать» puts the caption on the clipboard (prd 3.22.8); the trip settings popover with
 * «Применить», Esc and «Подобрать другие кадры» (prd 3.22.6.5); the phone layout at 360 px
 * (prd 3.22.6.9); the strip drag and «×» + «Вернуть» (prd 3.22.13); undo / redo by keyboard and
 * the header buttons (prd 3.24.1.6). Needs the shipped models
 * (skipped without them).
 */
import { expect, type Locator, type Page, test } from '@playwright/test';

import {
  folders,
  MODELS_INSTALLED,
  NO_MODELS_REASON,
  openEditor,
  row,
  rowKeys,
  RUN_TIMEOUT_MS,
  runToReview,
  saveAllZip,
  storedOverrides,
} from './fixtures/app';
import { writeSyntheticTrip } from './fixtures/syntheticTrip';
import { jpegInfo } from './fixtures/zip';

/** Height / width of the first slide tile of a row (CSS px). */
async function tileRatio(page: Page, key: string): Promise<number> {
  const box = await row(page, key).getByTestId('slide-open').first().boundingBox();
  if (box === null) throw new Error('slide tile is not visible');
  return box.height / box.width;
}

/** Centre of an element in page coordinates. */
async function centre(target: Locator): Promise<{ x: number; y: number }> {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (box === null) throw new Error('element is not visible');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Drags the handle of row `key` with the mouse to `to` (pointer events, prd 3.22.6.6). */
async function dragHandle(page: Page, key: string, to: { x: number; y: number }): Promise<void> {
  const from = await centre(row(page, key).getByTestId('row-handle'));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
}

/** Sizes `w×h` of every saved JPEG. */
function sizesOf(entries: ReadonlyArray<{ readonly data: Buffer }>): string[] {
  return [
    ...new Set(
      entries.map((e) => {
        const info = jpegInfo(e.data);
        return `${String(info.widthPx)}×${String(info.heightPx)}`;
      }),
    ),
  ];
}

/** Item ids of the strip tiles of row `key`, in DOM order. */
function tileIds(page: Page, key: string): Promise<string[]> {
  return row(page, key)
    .getByTestId('row-slide')
    .evaluateAll((tiles) => tiles.map((el) => el.getAttribute('data-item-id') ?? ''));
}

/** Selects a segmented option by its visible label inside `scope`. */
function option(scope: Locator | Page, name: string): Locator {
  return scope.getByRole('button', { name, exact: true });
}

test.describe('review', () => {
  test.skip(!MODELS_INSTALLED, NO_MODELS_REASON);
  test.describe.configure({ timeout: 3 * RUN_TIMEOUT_MS });

  test('reorders carousels of a day by pointer drag and renumbers the saved folders', async ({
    page,
  }) => {
    await page.goto('/');
    // Day 1 in two cities → two carousels in the first day group.
    const trip = await writeSyntheticTrip(page, { secondPlaceOnDay1: true });
    await runToReview(page, trip.files);
    const [first = '', second = ''] = await rowKeys(page);
    expect(second).not.toBe('');
    await expect(row(page, first)).toHaveAttribute('data-number', '01');
    await expect(row(page, second)).toHaveAttribute('data-number', '02');
    const secondTitle = (await row(page, second).getByTestId('row-title').textContent()) ?? '';

    // A drop outside the group is refused (prd 3.22.6.6): nothing moves.
    const list = await page.getByTestId('carousel-rows').boundingBox();
    if (list === null) throw new Error('rows not visible');
    await dragHandle(page, second, { x: list.x + list.width + 200, y: list.y });
    await expect(page.getByTestId('review-announce')).toHaveText(
      'Карусель можно переместить только внутри своего дня',
    );
    expect(await rowKeys(page)).toEqual([first, second]);

    // Drag the second carousel above the first one.
    const top = await centre(row(page, first).getByTestId('row-handle'));
    await dragHandle(page, second, { x: top.x, y: top.y - 20 });

    await expect.poll(() => rowKeys(page)).toEqual([second, first]);
    await expect(row(page, second)).toHaveAttribute('data-number', '01');
    await expect(row(page, first)).toHaveAttribute('data-number', '02');
    await expect.poll(() => storedOverrides(page)).toContain('"carouselOrder"');
    // prd 3.22.7.3: the folders are named by the publication numbers.
    const saved = await saveAllZip(page);
    expect(folders(saved.entries)[1]).toMatch(new RegExp(`^01 ${secondTitle}`));

    // Keyboard alternative: Alt+↓ on the handle moves it back down.
    await row(page, second).getByTestId('row-handle').focus();
    await page.keyboard.press('Alt+ArrowDown');
    await expect.poll(() => rowKeys(page)).toEqual([first, second]);
    await expect(row(page, second).getByTestId('row-handle')).toBeFocused();
  });

  test('reorders the strip by drag and undoes a removal with «Вернуть»', async ({ page }) => {
    // prd 3.22.13.5: drag the 3rd tile to the 1st place → new order, the new cover first;
    // «×» then «Вернуть» → the strip is back as before
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);
    await runToReview(page, trip.files);
    const [key = ''] = await rowKeys(page);
    const tiles = row(page, key).getByTestId('row-slide');
    const before = await tileIds(page, key);
    expect(before.length).toBeGreaterThanOrEqual(3);
    const [a = '', b = '', c = '', ...rest] = before;

    const from = await centre(tiles.nth(2));
    const to = await centre(tiles.nth(0));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x - 40, to.y, { steps: 12 });
    await page.mouse.up();

    await expect.poll(() => tileIds(page, key)).toEqual([c, a, b, ...rest]);
    await expect(page.getByTestId('photo-viewer')).toHaveCount(0); // the drop opened nothing
    await expect(tiles.first().getByTestId('slide-canvas')).toHaveAttribute('data-state', 'ready');
    await expect.poll(() => storedOverrides(page)).toContain(`"coverId":"${c}"`);

    const reordered = await tileIds(page, key);
    await tiles.nth(1).hover();
    await tiles.nth(1).getByTestId('row-slide-remove').click();
    await expect.poll(() => tileIds(page, key)).toEqual(reordered.filter((_, i) => i !== 1));
    await expect(page.getByRole('status').filter({ hasText: 'Кадр убран' })).toBeVisible();
    await page.getByTestId('toast-action').click();

    await expect.poll(() => tileIds(page, key)).toEqual(reordered);
    await expect(page.getByTestId('toast-action')).toHaveCount(0);
  });

  test('undoes a removal and a format change with Ctrl+Z and redoes them with Ctrl+Shift+Z', async ({
    page,
  }) => {
    // prd 3.24.5 (undo part), 3.24.1.6: remove a slide, change the format, Ctrl+Z ×2 → the original
    // strip and format; Ctrl+Shift+Z re-applies; Ctrl+Z inside the caption field stays native
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);
    await runToReview(page, trip.files);
    const [key = ''] = await rowKeys(page);
    const selector = page.getByTestId('format-selector');
    const undo = page.getByTestId('history-undo');
    const redo = page.getByTestId('history-redo');
    const announce = page.getByTestId('history-announce');
    const original = await tileIds(page, key);
    const removed = original.filter((_, i) => i !== 1);
    await expect(undo).toHaveAttribute('aria-disabled', 'true');
    await expect(redo).toHaveAttribute('aria-disabled', 'true');

    const tiles = row(page, key).getByTestId('row-slide');
    await tiles.nth(1).hover();
    await tiles.nth(1).getByTestId('row-slide-remove').click();
    await expect.poll(() => tileIds(page, key)).toEqual(removed);
    await option(selector, '1:1').click();
    await expect(option(selector, '1:1')).toHaveAttribute('aria-pressed', 'true');
    await expect(undo).not.toHaveAttribute('aria-disabled');

    await page.keyboard.press('Control+z');
    await expect(option(selector, '4:5')).toHaveAttribute('aria-pressed', 'true');
    await expect(announce).toHaveText('Действие отменено');
    await page.keyboard.press('Control+z');

    await expect.poll(() => tileIds(page, key)).toEqual(original);
    await expect(option(selector, '4:5')).toHaveAttribute('aria-pressed', 'true');
    await expect(undo).toHaveAttribute('aria-disabled', 'true');

    await page.keyboard.press('Control+Shift+z');

    await expect.poll(() => tileIds(page, key)).toEqual(removed);
    await expect(announce).toHaveText('Действие повторено');
    await expect(option(selector, '4:5')).toHaveAttribute('aria-pressed', 'true');
    await redo.click();
    await expect(option(selector, '1:1')).toHaveAttribute('aria-pressed', 'true');

    // Inside the caption field the native text undo wins: the strip and format stay.
    const caption = row(page, key).getByTestId('caption-input');
    await caption.click();
    await page.keyboard.press('Control+z');
    await expect(caption).toBeFocused();
    expect(await tileIds(page, key)).toEqual(removed);
    await expect(option(selector, '1:1')).toHaveAttribute('aria-pressed', 'true');
    await expect(announce).toHaveText('Действие повторено');
  });

  test('changes the preview aspect and the saved JPEG sizes when the format changes', async ({
    page,
  }) => {
    // prd 3.22.3: 4:5 → 1080×1350 at the source width (800 px → min 1080), 1:1 → 1080×1080,
    // «Без обрезки» → the photo's own aspect (800×600 → 1080×810)
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);
    await runToReview(page, trip.files);
    const [key = ''] = await rowKeys(page);
    const selector = page.getByTestId('format-selector');
    await expect(option(selector, '4:5')).toHaveAttribute('aria-pressed', 'true');
    expect(await tileRatio(page, key)).toBeCloseTo(1.25, 1);

    await option(selector, '1:1').click();

    await expect.poll(() => tileRatio(page, key)).toBeCloseTo(1, 1);
    expect(sizesOf((await saveAllZip(page)).entries)).toEqual(['1080×1080']);

    await option(selector, 'Без обрезки').click();

    await expect(page.getByTestId('format-hint')).toBeVisible();
    await expect.poll(() => tileRatio(page, key)).toBeCloseTo(0.75, 1);
    // The editor hides the crop/fit toggle for «Без обрезки» (prd 3.22.3).
    const editor = await openEditor(page, key);
    await expect(editor.getByTestId('slide-mode')).toHaveCount(0);
    await row(page, key).getByTestId('row-edit').click();
    expect(sizesOf((await saveAllZip(page)).entries)).toEqual(['1080×810']);
  });

  test('puts the caption on the clipboard when «Скопировать» is clicked', async ({
    page,
    context,
  }) => {
    // prd 3.22.8: «Скопировать» → clipboard + toast «Скопировано»; never saved as a file
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);
    await runToReview(page, trip.files);
    const [key = ''] = await rowKeys(page);
    const caption = await row(page, key).getByTestId('caption-input').inputValue();
    expect(caption.length).toBeGreaterThan(0);

    await row(page, key).getByTestId('caption-copy').click();

    await expect(page.getByRole('status').filter({ hasText: 'Скопировано' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(caption);
  });

  test('applies, discards and reshuffles the trip settings and keeps the edits', async ({
    page,
  }) => {
    // prd 3.22.6.5: «Применить» rebuilds with the edits, Esc discards them, «Подобрать другие
    // кадры» rebuilds with a new seed and keeps the overrides
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);
    await runToReview(page, trip.files);
    const [key = ''] = await rowKeys(page);
    const editor = await openEditor(page, key);
    await editor.getByTestId('chapter-title').fill('Своя глава');
    await editor.getByTestId('chapter-title').press('Enter');
    await row(page, key).getByTestId('row-edit').click();
    const open = page.locator('[data-testid="trip-settings"]:visible');
    const popover = page.getByTestId('trip-settings-popover');

    await open.click();
    await expect(popover).toBeVisible();
    await expect(option(popover, 'Естественный')).toHaveAttribute('aria-pressed', 'true');
    await option(popover, 'Тёплый').click();
    await page.getByTestId('settings-apply').click();
    await expect(popover).toHaveCount(0);
    await open.click();
    await expect(option(popover, 'Тёплый')).toHaveAttribute('aria-pressed', 'true');

    await option(popover, 'Кино').click();
    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);
    await expect(open).toBeFocused();
    await open.click();
    await expect(option(popover, 'Тёплый')).toHaveAttribute('aria-pressed', 'true');

    await page.getByTestId('rebuild').click();

    await expect(popover).toHaveCount(0);
    await expect(row(page, key).getByTestId('row-title')).toHaveText('Своя глава');
    expect(await storedOverrides(page)).toContain('Своя глава');
  });
});

test.describe('review on a phone', () => {
  test.skip(!MODELS_INSTALLED, NO_MODELS_REASON);
  test.describe.configure({ timeout: 2 * RUN_TIMEOUT_MS });
  test.use({ viewport: { width: 360, height: 740 } });

  test('shows chips, 128 px strips and the excluded bar without horizontal scroll at 360 px', async ({
    page,
  }) => {
    // prd 3.22.6.9
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);
    await runToReview(page, trip.files);

    await expect(page.getByTestId('review-sidebar')).toBeHidden();
    await expect(page.getByTestId('header-trip-name')).toBeVisible();
    const chips = page.getByTestId('group-chip');
    await expect(chips).toHaveCount(3);
    await expect(chips.nth(1)).toHaveAttribute('aria-current', 'true');
    const filled = () =>
      chips.nth(1).evaluate((el) => {
        const style = getComputedStyle(el);
        return (
          style.backgroundColor === style.borderColor &&
          style.backgroundColor !== 'rgba(0, 0, 0, 0)'
        );
      });
    await expect.poll(filled).toBe(true); // after the colour transition
    await chips.first().click();
    await expect(chips.first()).toHaveAttribute('aria-current', 'true');
    await expect(page.getByTestId('group-view')).toHaveAttribute('data-key', 'summary');
    await chips.nth(1).click();
    const [key = ''] = await rowKeys(page);
    const tile = await row(page, key).getByTestId('row-slide').first().boundingBox();
    expect(tile?.width).toBe(128); // prd 3.22.13.2
    await expect(row(page, key).getByTestId('row-save-icon')).toBeVisible();
    await expect(row(page, key).getByTestId('caption-copy')).toBeVisible();
    // prd 3.24.1.6: «Отменить» / «Повторить» in the phone header, 44 px targets
    for (const id of ['history-undo', 'history-redo']) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box?.height).toBe(44);
      expect(box?.width).toBeGreaterThanOrEqual(44);
    }
    const excluded = page.getByTestId('nav-excluded-mobile');
    await expect(excluded).toBeVisible();
    await expect(excluded).toHaveText(/^Исключено · \d+$/);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
