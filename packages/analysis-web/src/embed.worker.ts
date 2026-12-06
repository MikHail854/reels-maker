/**
 * Embedding worker entry (prd 3.2.1, 3.3, 3.5): OpenAI CLIP ViT-B/32 int8 on ONNX Runtime Web,
 * **WASM EP only** (planning §3: the WebGPU EP returns wrong embeddings), 4 threads when the page is
 * cross-origin isolated, else 1. The API lives in `embedWorkerMain.ts`; the client in `embedClient.ts`.
 */
import * as Comlink from 'comlink';
import * as ort from 'onnxruntime-web/wasm';

import { ortWasmRuntime } from './embedding/embedder';
import { createEmbedWorkerApi } from './embedWorkerMain';

Comlink.expose(
  createEmbedWorkerApi({
    createRuntime: (init) =>
      ortWasmRuntime(ort, {
        crossOriginIsolated: self.crossOriginIsolated,
        hardwareConcurrency: self.navigator.hardwareConcurrency,
        wasmPaths: init.wasmPaths,
      }),
  }),
);
