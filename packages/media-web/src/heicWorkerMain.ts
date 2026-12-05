/**
 * Message loop of the libheif worker (prd 3.2.4), kept apart from `heic.worker.ts` so tests can
 * drive it with a fake scope. One decode at a time (prd 3.13: one photo per worker); the result
 * bitmap is transferred back. An asynchronous throw inside libheif-js (e.g. in `display()`'s
 * `setTimeout`) surfaces as `unhandledrejection`/`error`: it fails the in-flight request at once
 * (the pool then replaces this worker) instead of waiting for the pool timeout.
 */
import { AppError, type SerializedAppError, serializeAppError, toAppError } from '@trip-pack/core';

import {
  type HeicWorkerRequest,
  type HeicWorkerResponse,
  isHeicWorkerRequest,
} from './heicProtocol';
import type { BytesHolder, LibheifTarget } from './libheif';

/** The worker global scope, narrowed to what the loop needs. */
export type HeicWorkerScope = {
  addEventListener(type: string, listener: (event: Event) => void): void;
  postMessage(message: HeicWorkerResponse, options?: StructuredSerializeOptions): void;
};

/** Decoder used by the loop (libheif in production). */
export type HeicWorkerDecode = (holder: BytesHolder, target: LibheifTarget) => Promise<ImageBitmap>;

function decodeFailure(e: unknown): SerializedAppError {
  if (e instanceof AppError) return serializeAppError(e);
  return serializeAppError(
    new AppError('E_DECODE_FAILED', 'libheif failed asynchronously', {
      cause: e,
      details: { reason: 'async failure' },
    }),
  );
}

async function readFile(file: Blob): Promise<BytesHolder> {
  try {
    return { bytes: new Uint8Array(await file.arrayBuffer()) }; // a photo, never a video (prd 3.13)
  } catch (e) {
    throw new AppError('E_DECODE_FAILED', 'File could not be read', { cause: e });
  }
}

/** Installs the request loop on `scope`. */
export function installHeicWorker(scope: HeicWorkerScope, decode: HeicWorkerDecode): void {
  let queue: Promise<void> = Promise.resolve();
  let inFlight: number | null = null;

  const fail = (id: number, error: SerializedAppError): void => {
    if (inFlight === id) inFlight = null;
    scope.postMessage({ type: 'failed', id, error });
  };
  const onAsyncFailure = (reason: unknown): void => {
    if (inFlight !== null) fail(inFlight, decodeFailure(reason));
  };
  scope.addEventListener('unhandledrejection', (event) => {
    event.preventDefault();
    onAsyncFailure((event as PromiseRejectionEvent).reason);
  });
  scope.addEventListener('error', (event) => {
    event.preventDefault();
    onAsyncFailure(event instanceof ErrorEvent ? (event.error ?? event.message) : event);
  });

  const run = async (request: HeicWorkerRequest): Promise<void> => {
    inFlight = request.id;
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await decode(await readFile(request.file), request);
      if (inFlight !== request.id) {
        bitmap.close(); // already failed by an async error
        return;
      }
      scope.postMessage({ type: 'decoded', id: request.id, bitmap }, { transfer: [bitmap] });
      inFlight = null;
    } catch (e) {
      bitmap?.close(); // not transferred (e.g. postMessage threw)
      if (inFlight === request.id) fail(request.id, serializeAppError(toAppError(e)));
    }
  };

  scope.addEventListener('message', (event) => {
    const request = (event as MessageEvent<unknown>).data;
    if (!isHeicWorkerRequest(request)) return;
    queue = queue.then(() => run(request));
  });
}
