import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const HERE = dirname(fileURLToPath(import.meta.url));
const pkgDir = (pkg: string): string => resolve(HERE, 'node_modules', pkg);

/**
 * Cross-origin isolation (COOP/COEP) enables SharedArrayBuffer, which multithreaded
 * WASM (ONNX Runtime Web) needs. Same pattern as apps/web/vite.config.ts.
 */
const crossOriginIsolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

/**
 * Same-origin static mounts (prd 3.13 / reels-media-pipeline §6: no CDN, everything from our origin):
 * - /ort/*        → onnxruntime-web dist (wasm + loader .mjs)
 * - /mediapipe/*  → @mediapipe/tasks-vision wasm
 * - /models/*     → public/models (downloaded by tools/ml; git-ignored; never copied into dist)
 */
const MOUNTS: Record<string, string> = {
  '/ort/': join(pkgDir('onnxruntime-web'), 'dist'),
  '/mediapipe/': join(pkgDir('@mediapipe/tasks-vision'), 'wasm'),
  '/models/': join(HERE, 'public', 'models'),
};

const CONTENT_TYPES: Record<string, string> = {
  '.wasm': 'application/wasm',
  '.mjs': 'text/javascript',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
};

function serveMounts(req: IncomingMessage, res: ServerResponse, next: () => void): void {
  const url = (req.url ?? '').split('?')[0] ?? '';
  const prefix = Object.keys(MOUNTS).find((p) => url.startsWith(p));
  const root = prefix === undefined ? undefined : MOUNTS[prefix];
  if (prefix === undefined || root === undefined) {
    next();
    return;
  }
  const file = resolve(root, decodeURIComponent(url.slice(prefix.length)));
  if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) {
    res.statusCode = 404;
    res.end();
    return;
  }
  res.setHeader('Content-Type', CONTENT_TYPES[extname(file)] ?? 'application/octet-stream');
  res.setHeader('Content-Length', String(statSync(file).size));
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  for (const [k, v] of Object.entries(crossOriginIsolationHeaders)) res.setHeader(k, v);
  createReadStream(file).pipe(res);
}

/** Lists files under `dir` (recursive), relative paths with forward slashes. */
function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => relative(dir, join(d.parentPath, d.name)).split(sep).join('/'));
}

function sameOriginAssets(): Plugin {
  return {
    name: 'spike-ml-same-origin-assets',
    configureServer(server) {
      server.middlewares.use(serveMounts);
    },
    configurePreviewServer(server) {
      server.middlewares.use(serveMounts);
    },
    // Build: copy ORT/MediaPipe wasm and small public files (prompts, heads, models.json), but never model weights.
    generateBundle() {
      const emit = (fileName: string, source: Uint8Array): void => {
        this.emitFile({ type: 'asset', fileName, source });
      };
      for (const [prefix, root] of Object.entries(MOUNTS)) {
        if (prefix === '/models/') continue;
        for (const f of listFiles(root)) {
          if (f.endsWith('.map')) continue;
          if (prefix === '/ort/' && !f.startsWith('ort-wasm-')) continue;
          emit(`${prefix.slice(1)}${f}`, readFileSync(join(root, f)));
        }
      }
      const publicDir = join(HERE, 'public');
      for (const f of listFiles(publicDir)) {
        if (!f.startsWith('models/')) emit(f, readFileSync(join(publicDir, f)));
      }
    },
  };
}

export default defineConfig({
  plugins: [sameOriginAssets()],
  server: { headers: crossOriginIsolationHeaders },
  preview: { headers: crossOriginIsolationHeaders },
  worker: { format: 'es' },
  // ORT ships its own wasm loader; pre-bundling breaks its relative asset resolution.
  optimizeDeps: { exclude: ['onnxruntime-web', 'libheif-js'] }, // libheif: self-contained wasm bundle
  build: { target: 'es2022', copyPublicDir: false, chunkSizeWarningLimit: 2000 },
});
