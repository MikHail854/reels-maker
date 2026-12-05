import { playwright } from '@vitest/browser-playwright';
import { defineProject } from 'vitest/config';

/**
 * render-web runs in Vitest browser mode (Chromium via Playwright): the renderer needs WebGL2,
 * OffscreenCanvas and Workers (reels-conventions §7).
 *
 * WebGL is forced onto SwiftShader (ANGLE software rasterizer) so golden images do not depend on
 * the GPU/driver of the machine. `pnpm test:update-golden` (`--mode update-golden`) rewrites
 * `test/golden/*.png` instead of comparing.
 */
export default defineProject(({ mode }) => ({
  optimizeDeps: { include: ['@trip-pack/core > zod', 'zod', 'pixelmatch'] },
  test: {
    name: 'render-web',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    provide: { updateGolden: mode === 'update-golden' },
    browser: {
      enabled: true,
      provider: playwright({
        launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
      }),
      headless: true,
      screenshotFailures: false,
      instances: [{ browser: 'chromium' }],
    },
  },
}));
