import { defineConfig, devices } from '@playwright/test';

const PORT = 4173;

/**
 * `DEPLOY_URL` set (CI deploy job, docs/deploy.md): run against that deployed site, no local server.
 * Otherwise against the production build served by `vite preview` (COOP/COEP + CSP enabled).
 */
const DEPLOY_URL = process.env['DEPLOY_URL'];

/**
 * Vite through Node directly (not `pnpm …`), so the web server starts whether or not pnpm is on
 * PATH (`npx pnpm e2e`, `npx playwright test`, CI). Runs in `apps/web`.
 */
const VITE = 'node node_modules/vite/bin/vite.js';

/** CI sets this after its own Build step: serve that `dist` instead of building it again. */
const SKIP_BUILD = Boolean(process.env['E2E_SKIP_BUILD']);
const PREVIEW = `${VITE} preview --port ${String(PORT)} --strictPort`;

export default defineConfig({
  testDir: './apps/web/e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  forbidOnly: Boolean(process.env['CI']),
  retries: process.env['CI'] ? 2 : 0,
  reporter: process.env['CI'] ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: DEPLOY_URL ?? `http://localhost:${String(PORT)}`,
    trace: 'on-first-retry',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  ...(DEPLOY_URL
    ? {}
    : {
        webServer: {
          command: SKIP_BUILD ? PREVIEW : `${VITE} build && ${PREVIEW}`,
          cwd: './apps/web',
          url: `http://localhost:${String(PORT)}`,
          reuseExistingServer: !process.env['CI'],
          timeout: 180_000,
        },
      }),
});
