import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { createReadStream, existsSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig, type Plugin } from 'vite';

/**
 * Cross-origin isolation (COOP/COEP) enables SharedArrayBuffer, which multithreaded
 * WASM (ONNX Runtime Web) needs. Applied to both the dev server and `vite preview`.
 */
const crossOriginIsolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

/**
 * Content-Security-Policy (privacy: no user data and no telemetry leave the device). Above all
 * `connect-src 'self'`: `@mediapipe/tasks-vision` 1.3.0 creates a usage-metrics logger per task
 * that POSTs to `https://odml.pa.googleapis.com/v1/log`; the CSP blocks it and the logger stops
 * silently (it sets its `error` and clears its timer). Same-origin only otherwise:
 * - `script-src 'wasm-unsafe-eval'`: ONNX Runtime, MediaPipe and libheif compile wasm;
 * - `worker-src 'self' blob:`: module workers (+ blob workers some wasm loaders create);
 * - `img-src` / `connect-src` `blob: data:`: local object URLs and inlined assets (never remote).
 * Dev only: Vite's inline React-refresh preamble and injected `<style>` tags need
 * `'unsafe-inline'`, HMR needs its websocket.
 * Worker scripts get the same header (Vite serves them through the same server), and a worker's
 * CSP comes from its own response, so the policy covers the analysis/render workers too.
 * T22: `apps/web/public/_headers` (static hosting) must carry the same production policy.
 */
function contentSecurityPolicy(dev: boolean): string {
  const inline = dev ? " 'unsafe-inline'" : '';
  return [
    "default-src 'self'",
    `script-src 'self' 'wasm-unsafe-eval'${inline}`,
    "worker-src 'self' blob:",
    `style-src 'self'${inline}`,
    "img-src 'self' blob: data:",
    `connect-src 'self' blob: data:${dev ? ' ws: wss:' : ''}`,
    "font-src 'self'",
    "media-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function securityHeaders(dev: boolean): Record<string, string> {
  return {
    ...crossOriginIsolationHeaders,
    'Content-Security-Policy': contentSecurityPolicy(dev),
  };
}

/** MediaPipe Tasks Vision wasm folder served from `public/` (analysis-web faces worker). */
const MEDIAPIPE_WASM_PATH = '/models/mediapipe/wasm/';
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
  plugins: [react(), tailwindcss(), serveMediaPipeLoaderRaw()],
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
