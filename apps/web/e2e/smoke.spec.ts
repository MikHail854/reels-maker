import { expect, test } from '@playwright/test';

test.describe('app shell', () => {
  test('is cross-origin isolated when served with COOP/COEP headers', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByTestId('screen-pick')).toBeVisible();
    expect(await page.evaluate(() => globalThis.crossOriginIsolated)).toBe(true);
  });

  test('keeps the chosen theme after a reload', async ({ page }) => {
    // prd 3.22.2: the header toggle stores "light" | "dark" and sets <html data-theme>
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/');
    const toggle = page.getByTestId('theme-toggle');
    await expect(toggle).toHaveAttribute('data-theme-current', 'light');
    await expect(toggle).toHaveText('Тёмная тема');

    await toggle.click();
    await page.reload();

    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.getByTestId('theme-toggle')).toHaveText('Светлая тема');
    expect(await page.evaluate(() => localStorage.getItem('tripPack.theme'))).toBe('dark');
    const background = await page.evaluate(
      () => getComputedStyle(document.documentElement).backgroundColor,
    );
    expect(background).toBe('rgb(20, 20, 19)'); // dark bg #141413 (prd 3.22.1)
  });

  test('shows the privacy note on the pick screen when opened', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByTestId('privacy-note')).toHaveText('Файлы не покидают ваше устройство');
  });

  test('blocks connections to other origins from the page and from workers', async ({ page }) => {
    // Privacy: nothing leaves the device (CSP connect-src 'self'), e.g. the MediaPipe usage logger.
    const response = await page.goto('/');
    expect(response?.headers()['content-security-policy']).toContain("connect-src 'self'");

    const results = await page.evaluate(async () => {
      const target = 'https://odml.pa.googleapis.com/v1/log';
      const fromPage = await fetch(target, { method: 'POST' }).then(
        () => 'sent',
        () => 'blocked',
      );
      const code = `fetch(${JSON.stringify(target)}, { method: 'POST' }).then(() => postMessage('sent'), () => postMessage('blocked'));`;
      const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      const worker = new Worker(url);
      const fromWorker = await new Promise<unknown>((resolve) => {
        worker.onmessage = (event) => {
          resolve(event.data);
        };
      });
      worker.terminate();
      URL.revokeObjectURL(url);
      return { fromPage, fromWorker };
    });

    expect(results).toEqual({ fromPage: 'blocked', fromWorker: 'blocked' });
  });
});
