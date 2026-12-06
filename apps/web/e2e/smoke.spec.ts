import { expect, test } from '@playwright/test';

test.describe('app shell', () => {
  test('is cross-origin isolated when served with COOP/COEP headers', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByTestId('screen-pick')).toBeVisible();
    expect(await page.evaluate(() => globalThis.crossOriginIsolated)).toBe(true);
  });

  test('shows the privacy note on the pick screen when opened', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByTestId('privacy-note')).toHaveText('Файлы не покидают устройство');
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
