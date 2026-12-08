// Values passed from vitest.config.ts `test.provide` to the browser tests.
declare module 'vitest' {
  export interface ProvidedContext {
    /** `pnpm test:update-golden`: rewrite golden PNGs instead of comparing. */
    updateGolden: boolean;
    /** `pnpm test:perf`: run the render timing bench (`test/perf.test.ts`). */
    perf: boolean;
  }
}

export {};
