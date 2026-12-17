/** Header and way back on the About and legal pages; an analysed trip survives both. */
import { expect, type Page, test } from '@playwright/test';

import { RUN_TIMEOUT_MS, runToAllCarousels } from './fixtures/app';
import { writeSyntheticTrip } from './fixtures/syntheticTrip';

/** Text widths change when Inter replaces the fallback font. */
async function fontsReady(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

/** Left edge of the product name and right edge of the theme toggle's row, in CSS px. */
async function headerEdges(page: Page): Promise<ReadonlyArray<number>> {
  await fontsReady(page);
  const title = await page
    .getByRole('banner')
    .getByText('Trip Pack', { exact: true })
    .boundingBox();
  const toggle = await page.getByTestId('theme-toggle').boundingBox();
  if (title === null || toggle === null) throw new Error('the header is not visible');
  return [title.x, title.y + title.height / 2, toggle.x, toggle.y].map(Math.round);
}

test('keeps the header in place on the start, about and legal pages', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('screen-pick')).toBeVisible();
  const start = await headerEdges(page);

  await page.getByTestId('nav-about').click();
  await expect(page.getByTestId('screen-about')).toBeVisible();
  expect(await headerEdges(page)).toEqual(start);
  for (const id of ['privacy', 'terms']) {
    await page.goto(`/?page=${id}`);
    await expect(page.getByTestId(`legal-${id}`)).toBeVisible();
    expect(await headerEdges(page), id).toEqual(start);
  }
});

test('opens the start page from a legal page visited directly', async ({ page }) => {
  for (const control of ['nav-back', 'nav-home']) {
    await page.goto('/?page=terms');
    await page.getByTestId(control).click();

    await expect(page.getByTestId('screen-pick')).toBeVisible();
    expect(new URL(page.url()).search).toBe('');
  }
});

test('opens the start page when the product name is clicked', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-about').click();
  await page.getByTestId('nav-home').click();
  await expect(page.getByTestId('screen-pick')).toBeVisible();

  await page.getByTestId('nav-about').click();
  await page.getByTestId('page-links').getByRole('link').first().click();
  await page.getByTestId('nav-home').click();
  await expect(page.getByTestId('screen-pick')).toBeVisible();
  expect(new URL(page.url()).search).toBe('');
});

test('keeps the analysed trip on the way through the legal pages', async ({ page }) => {
  test.setTimeout(2 * RUN_TIMEOUT_MS);
  await page.route('**/models/**', (route) => route.abort());
  await page.goto('/');
  const trip = await writeSyntheticTrip(page);
  await runToAllCarousels(page, trip.files);

  // The sidebar links react over the whole row, not only over the words.
  const about = page.locator('[data-testid="nav-about"]:visible');
  const group = await page.locator('[data-testid="group-nav"]:visible').first().boundingBox();
  const aboutBox = await about.boundingBox();
  expect(aboutBox?.width).toBe(group?.width);
  expect(aboutBox?.x).toBe(group?.x);
  await about.click({ position: { x: (aboutBox?.width ?? 0) - 5, y: 5 } });
  await page.getByTestId('page-links').getByRole('link').first().click();
  await expect(page.getByTestId('legal-privacy')).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('screen-about')).toBeVisible();
  await page.getByTestId('page-links').getByRole('link').first().click();
  await page.getByTestId('nav-back').click();
  await expect(page.getByTestId('screen-review')).toBeVisible();

  // The excluded bin keeps its menu in the same left column as Review.
  const column = () => page.locator('aside:visible').first().boundingBox();
  const review = await column();
  await page.getByTestId('nav-excluded').click();
  await expect(page.getByTestId('screen-excluded')).toBeVisible();
  expect(await column()).toEqual(review);
  await page.getByTestId('nav-back').click();

  // The product name asks first; the answer decides.
  await page.getByTestId('nav-home').click();
  await page.getByTestId('restart-cancel').click();
  await expect(page.getByTestId('restart-dialog')).toHaveCount(0);
  await expect(page.getByTestId('screen-review')).toBeVisible();
  await page.getByTestId('nav-home').click();
  await page.getByTestId('restart-confirm').click();
  await expect(page.getByTestId('screen-pick')).toBeVisible();
  await expect(page.getByTestId('restart-dialog')).toHaveCount(0);
});

test('keeps the page links in place at the bottom of the start and information pages', async ({
  page,
}) => {
  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 360, height: 640 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto('/');
    const links = page.getByTestId('page-links');
    const items = [
      links.getByTestId('nav-about'),
      links.getByRole('link').first(),
      links.getByRole('link').last(),
    ];
    const places = () => Promise.all(items.map((item) => item.boundingBox()));
    await expect(links).toBeVisible();
    await fontsReady(page);
    const start = await places();
    expect(start[0]?.y).toBeGreaterThan(viewport.height - 48);

    // One can walk through all three pages without moving up, then leave with «Назад».
    for (const [index, id] of ['screen-about', 'legal-privacy', 'legal-terms'].entries()) {
      await items[index]?.click();
      await expect(page.getByTestId(id)).toBeVisible();
      expect(await places(), id).toEqual(start);
      const back = await page.getByTestId('nav-back').boundingBox();
      expect(back, id).not.toBeNull();
      expect((back?.x ?? 0) + (back?.width ?? 0), id).toBeLessThan(start[0]?.x ?? 0);
    }
    await page.getByTestId('nav-back').click();
    await expect(page.getByTestId('screen-pick')).toBeVisible();
    expect(new URL(page.url()).search).toBe('');
  }
});

test('opens about from a legal page', async ({ page }) => {
  await page.goto('/?page=privacy');
  await page.getByTestId('nav-about').click();

  await expect(page.getByTestId('screen-about')).toBeVisible();
  expect(new URL(page.url()).search).toBe('');
});
