import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'analysis-web',
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
  },
});
