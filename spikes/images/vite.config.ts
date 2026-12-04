import { defineConfig } from 'vite';

/**
 * Cross-origin isolation (COOP/COEP): same headers as apps/web. Needed for
 * `performance.measureUserAgentSpecificMemory()` and to measure under production conditions.
 */
const crossOriginIsolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  server: { headers: crossOriginIsolationHeaders, port: 5174, strictPort: true },
  preview: { headers: crossOriginIsolationHeaders },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 4096 },
  // libheif's wasm bundle is large and self-contained; keep it out of dependency pre-bundling.
  optimizeDeps: { exclude: ['libheif-js'] },
});
