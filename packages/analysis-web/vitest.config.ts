import { configDefaults, defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'analysis-web',
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // Browser-mode suites run with vitest.browser.config.ts.
    exclude: [...configDefaults.exclude, '**/*.browser.test.ts'],
  },
});
