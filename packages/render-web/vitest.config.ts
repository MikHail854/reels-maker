import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'render-web',
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
  },
});
