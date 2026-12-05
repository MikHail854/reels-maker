import { playwright } from '@vitest/browser-playwright';
import { defineProject } from 'vitest/config';

/**
 * export-web runs in Vitest browser mode (Chromium via Playwright): export needs the renderer
 * worker (WebGL2, OffscreenCanvas), createImageBitmap, streams and the File System Access API
 * (OPFS handles stand in for a picked directory) (reels-conventions §7).
 *
 * WebGL is forced onto SwiftShader (ANGLE software rasterizer), as in render-web, so the real-render
 * integration test does not depend on the machine's GPU.
 */
export default defineProject({
  optimizeDeps: { include: ['@trip-pack/core > zod', 'zod', 'client-zip'] },
  test: {
    name: 'export-web',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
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
});
