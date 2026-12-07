/**
 * Face worker entry (prd 2.2, 3.2.2, 3.5, 3.16.3): MediaPipe Face Detector for count/boxes + Face
 * Landmarker on face crops for smile/eyesOpen/jawOpen and the alignment keypoints (T3 decision), and
 * the SFace identity model on ONNX Runtime Web (WASM EP only, planning §3) for the face identities.
 * One MediaPipe instance and one SFace session per pool worker; ORT runs single-threaded here, since
 * the pool already uses one worker per core (prd 3.13). The API lives in `facesWorkerMain.ts`, the
 * client in `facesClient.ts`.
 */
import * as Comlink from 'comlink';
import * as ort from 'onnxruntime-web/wasm';

import { ortWasmRuntime } from './embedding/embedder';
import { createMediaPipeFaceRuntime, type FaceImage, pixelsToCanvas } from './faces/mediapipe';
import { createSFaceIdentifier } from './faces/sface';
import { createFacesWorkerApi } from './facesWorkerMain';
import { SFACE_FP32 } from './models';

Comlink.expose(
  createFacesWorkerApi<FaceImage>({
    createRuntime: (init, bytes) =>
      createMediaPipeFaceRuntime({ wasmBaseUrl: init.wasmBaseUrl }, bytes),
    createIdentifier: (_init, bytes) =>
      createSFaceIdentifier(
        // One thread: hardwareConcurrency 1 clamps the ORT WASM threads (wasmThreads).
        ortWasmRuntime(ort, {
          crossOriginIsolated: self.crossOriginIsolated,
          hardwareConcurrency: 1,
          // The zoo graph lists its weights as graph inputs: ORT warns once per weight
          // ("Initializer … appears in graph inputs", it only blocks constant folding).
          sessionLogSeverity: 3,
        }),
        bytes,
        SFACE_FP32,
      ),
    toImage: (input) => (input instanceof ImageBitmap ? input : pixelsToCanvas(input)),
  }),
);
