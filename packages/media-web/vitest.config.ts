import { playwright } from '@vitest/browser-playwright';
import { defineProject } from 'vitest/config';

/**
 * media-web runs in Vitest browser mode (Chromium via Playwright): ingest needs real `File`/`Blob`,
 * `crypto.subtle`, WebCodecs and OffscreenCanvas (reels-conventions §7).
 */
export default defineProject({
  // Pre-bundle up front so Vite does not reload the page mid-run.
  // libheif's wasm bundle is large and self-contained: loaded as-is (lazy chunk), never pre-bundled.
  optimizeDeps: {
    include: ['@trip-pack/core > zod', 'exifr', 'mediabunny'],
    exclude: ['libheif-js'],
  },
  worker: { format: 'es' },
  test: {
    name: 'media-web',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    browser: {
      enabled: true,
      // A pinned browser zone (with DST) keeps time-zone tests deterministic on any machine.
      provider: playwright({ contextOptions: { timezoneId: 'Europe/Berlin' } }),
      headless: true,
      screenshotFailures: false,
      instances: [{ browser: 'chromium' }],
    },
  },
});
