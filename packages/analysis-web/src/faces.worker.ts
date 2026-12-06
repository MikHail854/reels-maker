/**
 * Face worker entry (prd 2.2, 3.2.2, 3.5): MediaPipe Face Detector for count/boxes + Face
 * Landmarker on face crops for smile/eyesOpen (T3 decision). One MediaPipe instance per pool worker;
 * the API lives in `facesWorkerMain.ts`, the client in `facesClient.ts`.
 */
import * as Comlink from 'comlink';

import { createMediaPipeFaceRuntime, type FaceImage, pixelsToCanvas } from './faces/mediapipe';
import { createFacesWorkerApi } from './facesWorkerMain';

Comlink.expose(
  createFacesWorkerApi<FaceImage>({
    createRuntime: (init, bytes) =>
      createMediaPipeFaceRuntime({ wasmBaseUrl: init.wasmBaseUrl }, bytes),
    toImage: (input) => (input instanceof ImageBitmap ? input : pixelsToCanvas(input)),
  }),
);
