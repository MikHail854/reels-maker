import { expect, test } from '@playwright/test';

test.describe('app shell', () => {
  test('is cross-origin isolated when served with COOP/COEP headers', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByTestId('isolation-status')).toHaveAttribute('data-isolated', 'true');
  });
});
