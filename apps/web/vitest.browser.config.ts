import tailwindcss from '@tailwindcss/vite';
import { playwright } from '@vitest/browser-playwright';
import { defineProject } from 'vitest/config';

/**
 * Browser-mode integration tests of the pipeline (Chromium via Playwright, T19): real ingest,
 * decode and metrics workers, IndexedDB. Separate from `vitest.config.ts` (node env); `pnpm test`
 * runs both.
 */
export default defineProject({
  // Layout tests (e.g. popover placement) import src/index.css; Tailwind builds it as in the app.
  plugins: [tailwindcss()],
  optimizeDeps: {
    include: [
      '@trip-pack/core > zod',
      '@trip-pack/analysis-web > comlink',
      '@trip-pack/analysis-web > idb',
      '@trip-pack/media-web > exifr',
      '@trip-pack/export-web > client-zip',
      'mediabunny',
      'react',
      'react-dom',
      'react-dom/client',
    ],
    // libheif's wasm bundle is loaded lazily as-is, never pre-bundled (as in media-web).
    exclude: ['libheif-js'],
  },
  worker: { format: 'es' },
  test: {
    name: 'web-browser',
    include: ['test/**/*.browser.test.ts'],
    browser: {
      enabled: true,
      provider: playwright(),
      headless: true,
      screenshotFailures: false,
      instances: [{ browser: 'chromium' }],
    },
  },
});
