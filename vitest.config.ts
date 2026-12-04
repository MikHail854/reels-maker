import { defineConfig } from 'vitest/config';

/**
 * Root Vitest config: aggregates every package's own `vitest.config.ts` as a project,
 * so `pnpm exec vitest` from the root (and IDEs) runs all suites at once.
 * The `boundaries` project holds repo-level tests (e.g. the ESLint package-boundary rules).
 * `pnpm test` runs packages through Turborepo, then the `boundaries` project.
 */
export default defineConfig({
  test: {
    projects: [
      'packages/*',
      'apps/web',
      {
        test: {
          name: 'boundaries',
          environment: 'node',
          include: ['test/**/*.test.ts'],
        },
      },
    ],
  },
});
