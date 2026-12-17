/// <reference types="node" />
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { playwright } from '@vitest/browser-playwright';
import { defineProject } from 'vitest/config';

/**
 * Browser-mode tests of analysis-web (Chromium via Playwright): the real MediaPipe face models and
 * the SFace identity model (ONNX Runtime Web) in a real module worker (T14, T32). Separate from `vitest.config.ts` (node env) so the node suites keep
 * running without a browser; `pnpm test` runs both.
 *
 * The MediaPipe wasm comes from the installed `@mediapipe/tasks-vision`; the git-ignored face models
 * from `apps/web/public/models/` (`tools/ml/install_app_models.py`). Both are served by Vite under
 * `/@fs/`; without the models the real-model suites are skipped.
 */
const repo = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(import.meta.url);
const wasmDir = dirname(require.resolve('@mediapipe/tasks-vision/vision_wasm_internal.wasm'));
const modelDir = join(repo, 'apps/web/public/models');
const hasModels =
  existsSync(join(modelDir, 'mediapipe/blaze_face_full_range.tflite')) &&
  existsSync(join(modelDir, 'mediapipe/face_landmarker.task')) &&
  existsSync(join(modelDir, 'sface/face_recognition_sface_2021dec.onnx.part0')); // T32

function fsUrl(path: string): string {
  return `/@fs/${path.replace(/\\/g, '/').replace(/^\/+/, '')}/`;
}

export default defineProject({
  define: {
    __FACES_WASM_BASE__: JSON.stringify(fsUrl(wasmDir)),
    __FACES_MODEL_BASE__: JSON.stringify(hasModels ? fsUrl(modelDir) : null),
  },
  optimizeDeps: {
    include: [
      '@trip-pack/core > zod',
      'comlink',
      '@mediapipe/tasks-vision',
      'onnxruntime-web/wasm',
      // Decode worker tests (prd 3.25.1): media-web deps reached inside the worker.
      '@trip-pack/media-web > exifr',
      'mediabunny',
    ],
    // libheif's wasm bundle is loaded lazily as-is, never pre-bundled (T8 note).
    exclude: ['libheif-js'],
  },
  worker: { format: 'es' },
  test: {
    name: 'analysis-web-browser',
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
