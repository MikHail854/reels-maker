/**
 * Happy path (T21, T66): pick a synthetic trip → processing → review (the sidebar: trip name,
 * stats, «Итоги поездки» first, the day groups) → «Сохранить все» as a ZIP → parse the download:
 * one 1080×1350 JPEG per slide, no EXIF/APP1 (prd 3.12), laid out as `<TripName>/<NN title>/NN.jpg`
 * with no originals (prd 3.22.7.3, 3.22.7.5), and no request leaves the origin; «Сохранить в
 * папку…» only with the folder API (prd 3.24.2.3). The same save into a picked folder (desktop
 * Chromium) through an origin-private folder. One carousel «Сохранить» → a browser download
 * `<NN title>.zip` with the progress bar while it renders and «Скачать снова» after (prd 3.24.2–3.24.3).
 * Also the excluded bin + restore (prd 3.11.3, 3.22.9).
 *
 * Needs the shipped models (git-ignored); skipped without them — the degraded path is covered by
 * errors.spec.ts.
 */
import { readFile } from 'node:fs/promises';

import { expect, type Page, test } from '@playwright/test';

import {
  collectForeignRequests,
  groupNav,
  openFirstDay,
  MODELS_INSTALLED,
  NO_MODELS_REASON,
  opfsFiles,
  row,
  rowKeys,
  RUN_TIMEOUT_MS,
  runToAllCarousels,
  runToReview,
  saveAllZip,
  SUMMARY,
  withOpfsDirectoryPicker,
  withoutDirectoryPicker,
} from './fixtures/app';
import { writeSyntheticTrip } from './fixtures/syntheticTrip';
import { jpegInfo, readStoredZip, type ZipEntry } from './fixtures/zip';

/** Whether the origin-private folder `name` was created (the folder picker was used). */
function opfsFolderExists(page: Page, name: string): Promise<boolean> {
  return page.evaluate(async (folder) => {
    const root = await navigator.storage.getDirectory();
    try {
      await root.getDirectoryHandle(folder);
      return true;
    } catch {
      return false;
    }
  }, name);
}

/**
 * prd 3.22.7.3: every entry is `<TripName>/<NN title>/NN.jpg` — the summary `00 Итоги поездки`
 * first, no `carousels/` or `originals/` level (prd 3.22.7.5: originals dropped).
 */
function expectSaveLayout(paths: ReadonlyArray<string>, root: string): void {
  const seen: string[] = [];
  for (const path of paths) {
    const [top, folder, file, ...rest] = path.split('/');
    expect({ top, rest }, path).toEqual({ top: root, rest: [] });
    expect(folder, path).toMatch(/^\d{2} ./);
    expect(file, path).toMatch(/^\d{2}\.jpg$/);
    if (seen.at(-1) !== folder) seen.push(folder ?? '');
  }
  expect(seen[0]).toBe('00 Итоги поездки');
  expect(seen).toEqual([...seen].sort());
}

/** prd 3.12, 3.22.3: 4:5 slides at the source width (≥ 1080), metadata stripped (no APP1). */
function expectPlainSlides(entries: ReadonlyArray<ZipEntry>): void {
  for (const entry of entries) {
    const info = jpegInfo(entry.data);
    expect({ name: entry.name, w: info.widthPx, h: info.heightPx }).toEqual({
      name: entry.name,
      w: 1080,
      h: 1350,
    });
    expect(info.appMarkers, entry.name).not.toContain(0xe1);
  }
}

test.describe('happy path', () => {
  test.skip(!MODELS_INSTALLED, NO_MODELS_REASON);
  test.describe.configure({ timeout: 2 * RUN_TIMEOUT_MS });

  test('saves metadata-free 1080×1350 slides of every carousel as a ZIP when the trip is analyzed', async ({
    page,
    context,
    baseURL,
  }) => {
    const foreign = collectForeignRequests(context, baseURL);
    await withoutDirectoryPicker(page);
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);

    await runToAllCarousels(page, trip.files);

    // prd 3.6: two days in two cities → two chapters; prd 3.22.6.2: «Итоги поездки» first, then
    // one day group per day; prd 3.22.6.4: all of them shown on open.
    await expect(page.getByTestId('review-chapters')).toHaveAttribute('data-count', '2');
    await expect(groupNav(page)).toHaveCount(3);
    await expect(groupNav(page).first()).toHaveAttribute('data-key', SUMMARY);
    await expect(groupNav(page).first()).toContainText('Итоги поездки');
    await expect(page.locator('[data-testid="review-section-all"]:visible')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByTestId('group-view')).toHaveCount(3);
    await openFirstDay(page);
    await expect(groupNav(page).nth(1)).toHaveAttribute('aria-current', 'true');
    await expect(page.getByTestId('review-stats')).toContainText(/\d+ файл\S* → \d+ лучш/);
    await expect(page.getByTestId('review-stats')).toContainText('2 главы · 3 карусели');
    await expect(page.getByTestId('trip-name')).not.toBeEmpty();
    await expect(page.getByTestId('error-blocking')).toHaveCount(0);

    // prd 3.24.2.3: without the folder API only «Скачать архив» is offered
    await page.getByTestId('save-all').click();
    await expect(page.getByTestId('save-all-start')).toHaveText('Скачать архив');
    await expect(page.getByTestId('save-all-folder')).toHaveCount(0);
    await page.getByTestId('save-all-dismiss').click();
    const { root, entries, slides } = await saveAllZip(page);

    expect(slides).toBeGreaterThanOrEqual(9); // ≥ 3 carousels × ≥ 3 slides each (prd 3.16.5)
    await expect(page.getByTestId('trip-name')).toHaveText(root); // prd 3.22.7.4
    expectSaveLayout(
      entries.map((e) => e.name),
      root,
    );
    expect(entries).toHaveLength(slides);
    expectPlainSlides(entries);
    expect(foreign).toEqual([]);
  });

  test('writes the same layout into a picked folder when the folder picker exists', async ({
    page,
  }) => {
    // prd 3.24.2.3: with the folder API the secondary «Сохранить в папку…» keeps the folder flow
    // of prd 3.22.7.2–7.3; prd 3.12.6: a new subfolder
    await withOpfsDirectoryPicker(page, 'picked');
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);
    await runToReview(page, trip.files);
    await page.getByTestId('save-all').click();
    const slides = Number(await page.getByTestId('save-all-summary').getAttribute('data-slides'));
    await expect(page.getByTestId('save-all-start')).toHaveText('Скачать архив');
    await expect(page.getByTestId('save-all-folder')).toHaveText('Сохранить в папку…');

    await page.getByTestId('save-all-folder').click();

    await expect(page.getByTestId('save-all-done')).toBeVisible({ timeout: RUN_TIMEOUT_MS });
    const paths = await opfsFiles(page, 'picked');
    const root = (await page.getByTestId('trip-name').textContent()) ?? '';
    expect(paths).toHaveLength(slides);
    expectSaveLayout(paths, root);
  });

  test('downloads one carousel as `<NN title>.zip` when the folder picker exists', async ({
    page,
  }) => {
    // prd 3.24.2.1: desktop Chromium with showDirectoryPicker → still a ZIP browser download
    await withOpfsDirectoryPicker(page, 'unused');
    await page.goto('/');
    const trip = await writeSyntheticTrip(page);
    await runToReview(page, trip.files);
    expect(await page.evaluate(() => 'showDirectoryPicker' in window)).toBe(true);
    const [key = ''] = await rowKeys(page);
    const number = (await row(page, key).getAttribute('data-number')) ?? '';
    const slideCount = await row(page, key).getByTestId('row-slide').count();
    // prd 3.24.3.1: the 4 px bar shows while the slides render (recorded, the run may be short)
    await page.evaluate((rowKey) => {
      const seen = { bar: false };
      (window as Window & { __rowBar?: typeof seen }).__rowBar = seen;
      new MutationObserver(() => {
        const bar = document.querySelector(
          `[data-testid="carousel-row"][data-key="${rowKey}"] [data-testid="row-save-bar"]`,
        );
        if (bar !== null && bar.getAttribute('role') === 'progressbar') seen.bar = true;
      }).observe(document.body, { childList: true, subtree: true });
    }, key);

    const downloading = page.waitForEvent('download');
    await row(page, key).getByTestId('row-save').click();
    const download = await downloading;

    expect(download.suggestedFilename()).toMatch(new RegExp(`^${number} .+\\.zip$`));
    const root = download.suggestedFilename().replace(/\.zip$/, '');
    const entries = readStoredZip(await readFile(await download.path()));
    expect(entries.map((e) => e.name)).toEqual(
      Array.from({ length: slideCount }, (_, i) => `${root}/${String(i + 1).padStart(2, '0')}.jpg`),
    );
    expectPlainSlides(entries);
    expect(
      await page.evaluate(() => (window as Window & { __rowBar?: { bar: boolean } }).__rowBar?.bar),
    ).toBe(true);
    // prd 3.24.2.2: «Скачать снова» for 60 s and the toast
    await expect(row(page, key).getByTestId('row-save-again')).toBeVisible();
    await expect(
      page.getByText(`Архив «${root}.zip» скачан — он в загрузках браузера`),
    ).toBeVisible();
    await expect(page.getByTestId('save-all')).toBeEnabled();
    expect(await opfsFolderExists(page, 'unused')).toBe(false);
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

    // «Вернуть» appears at the bottom centre of the photo under the pointer.
    const thumb = dark.getByTestId('excluded-thumb');
    const restore = dark.getByTestId('excluded-restore');
    await thumb.hover({ position: { x: 5, y: 5 } });
    const place = async (target: typeof thumb) => {
      const box = await target.boundingBox();
      if (box === null) throw new Error('not visible');
      return { x: box.x + box.width / 2, bottom: box.y + box.height };
    };
    const [button, photo] = [await place(restore), await place(thumb)];
    expect(Math.abs(button.x - photo.x)).toBeLessThan(1);
    expect(Math.abs(photo.bottom - button.bottom - 8)).toBeLessThan(1);
    await restore.click();

    await expect(page.getByTestId('excluded-total')).toHaveAttribute(
      'data-count',
      String(total - 1),
    );
    await expect(dark).toHaveCount(0);
    await page.getByTestId('nav-back').click();
    await expect(page.getByTestId('screen-review')).toBeVisible();
    // The restored photo is a kept photo of the day-1 chapter, not a slide (prd 3.11.3): the
    // «Добавить фото» picker lists it under that chapter, not under «Исключённые».
    const [key = ''] = await rowKeys(page);
    expect(
      await row(page, key)
        .getByTestId('row-slide')
        .evaluateAll((els) => els.map((e) => e.getAttribute('data-item-id'))),
    ).not.toContainEqual(expect.stringMatching(new RegExp(`^${trip.dark}:`)));
    await row(page, key).getByTestId('row-add').click();
    const drawer = page.getByTestId('add-drawer');
    await drawer.getByTestId('add-tab-all').click();
    const restored = (kind: string) =>
      drawer.locator(
        `[data-testid="add-group"][data-kind="${kind}"] [data-testid="add-candidate"][data-item-id^="${trip.dark}:"]`,
      );
    await expect(restored('chapter')).toHaveCount(1);
    await expect(restored('excluded')).toHaveCount(0);
  });
});
