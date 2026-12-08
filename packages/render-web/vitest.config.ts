import { playwright } from '@vitest/browser-playwright';
import { defineProject } from 'vitest/config';

/**
 * render-web runs in Vitest browser mode (Chromium via Playwright): the renderer needs WebGL2,
 * OffscreenCanvas and Workers (reels-conventions §7).
 *
 * WebGL is forced onto SwiftShader (ANGLE software rasterizer) so golden images do not depend on
 * the GPU/driver of the machine. `pnpm test:update-golden` (`--mode update-golden`) rewrites
 * `test/golden/*.png` instead of comparing. `pnpm test:perf` (`--mode perf`) runs only the render
 * timing bench (`test/perf.test.ts`) on the machine's GPU; it is skipped in the normal run.
 */
export default defineProject(({ mode }) => {
  const perf = mode === 'perf';
  return {
    optimizeDeps: { include: ['@trip-pack/core > zod', 'zod', 'pixelmatch'] },
    test: {
      name: 'render-web',
      include: perf ? ['test/perf.test.ts'] : ['src/**/*.test.ts', 'test/**/*.test.ts'],
      provide: { updateGolden: mode === 'update-golden', perf },
      ...(perf ? { testTimeout: 600_000 } : {}),
      browser: {
        enabled: true,
        provider: playwright({
          launchOptions: {
            // perf: the machine's GPU via ANGLE D3D11 — Windows-only, local bench, not part of CI
            args: perf
              ? ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist']
              : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
          },
        }),
        headless: true,
        screenshotFailures: false,
        instances: [{ browser: 'chromium' }],
      },
    },
  };
});
