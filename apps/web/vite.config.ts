import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { createReadStream, existsSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig, type Plugin } from 'vite';

import { buildInfoPlugin } from './build/buildInfo';
import { securityHeaders, staticHostingPlugin } from './build/securityHeaders';
import { thirdPartyLicensesPlugin } from './build/thirdPartyLicenses';
import { tiktokPlugin } from './build/tiktok';

/** MediaPipe Tasks Vision wasm folders (`wasm-<version>/`) served from `public/` (analysis-web faces worker). */
const MEDIAPIPE_WASM_PATH = '/models/mediapipe/wasm-';
const PUBLIC_DIR = fileURLToPath(new URL('./public', import.meta.url));

/**
 * Dev only: the faces worker `import()`s the MediaPipe ES-module loader from `public/` (with a
 * per-task `?task=` query). Vite's dev transform refuses imports of `/public` JS files (HTTP 500),
 * so these files are served as-is before it. A production build copies `public/` unchanged and
 * needs nothing (T20a: verified with `vite preview`).
 */
function serveMediaPipeLoaderRaw(): Plugin {
  return {
    name: 'trip-pack:mediapipe-loader-raw',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0] ?? '';
        if (!path.startsWith(MEDIAPIPE_WASM_PATH) || !path.endsWith('.js')) {
          next();
          return;
        }
        const file = resolve(PUBLIC_DIR, `.${path}`);
        if (!file.startsWith(PUBLIC_DIR + sep) || !existsSync(file)) {
          next();
          return;
        }
        res.setHeader('Content-Type', 'text/javascript');
        for (const [name, value] of Object.entries(securityHeaders(true))) {
          res.setHeader(name, value);
        }
        createReadStream(file).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    serveMediaPipeLoaderRaw(),
    staticHostingPlugin(),
    tiktokPlugin(),
    buildInfoPlugin(),
    thirdPartyLicensesPlugin(),
  ],
  // COOP/COEP + CSP (build/securityHeaders.ts); the build emits the same policy as `_headers` (T22).
  server: { headers: securityHeaders(true) },
  preview: { headers: securityHeaders(false) },
  optimizeDeps: {
    // Deps first reached inside module workers: pre-bundled up front so the dev server does not
    // re-optimize (and reload the page) in the middle of a run.
    include: [
      '@trip-pack/analysis-web > comlink',
      '@trip-pack/analysis-web > idb',
      '@trip-pack/media-web > exifr',
      '@trip-pack/analysis-web > onnxruntime-web/wasm',
      '@trip-pack/analysis-web > @mediapipe/tasks-vision',
      '@trip-pack/core > zod',
      'mediabunny',
    ],
    // libheif's wasm bundle is loaded lazily as-is, never pre-bundled (T8 note).
    exclude: ['libheif-js'],
  },
  worker: { format: 'es' },
  build: { target: 'es2022' },
});
