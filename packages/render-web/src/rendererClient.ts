import { AppError, deserializeAppError, toAppError } from '@trip-pack/core';

import {
  type LutUrls,
  type RenderOutput,
  type WorkerRequest,
  workerResponseSchema,
} from './protocol';
import type { RenderAdjustedRequest, RenderSlideRequest } from './renderSlide';

/** Options of {@link createRendererWorkerClient}. */
export type RendererWorkerClientOptions = {
  /** URLs of the look LUTs; only the chosen look's file is fetched, on first use. */
  readonly lutUrls: LutUrls;
  /** Worker to talk to; defaults to a new module worker running `renderer.worker.ts`. */
  readonly worker?: Worker;
};

/** Main-thread handle of the renderer worker; same contract as `SlideRenderer`. */
export type RendererWorkerClient = {
  /** Renders to an ImageBitmap (caller closes it). Takes ownership of `request.bitmap`. */
  renderToBitmap(request: RenderSlideRequest): Promise<ImageBitmap>;
  /**
   * Renders to a JPEG Blob q 0.95 without metadata (prd 3.17.1). Takes ownership of
   * `request.bitmap`.
   */
  renderToJpeg(request: RenderSlideRequest): Promise<Blob>;
  /**
   * Renders the whole photo with a colour and the look (slide viewer, prd 3.20.7) to an
   * ImageBitmap (caller closes it). Takes ownership of `request.bitmap`.
   */
  renderAdjusted(request: RenderAdjustedRequest): Promise<ImageBitmap>;
  /** Rejects pending renders with `E_CANCELLED` and terminates the worker. Idempotent. */
  dispose(): void;
};

type Pending = {
  readonly resolve: (result: ImageBitmap | Blob) => void;
  readonly reject: (error: AppError) => void;
};

function closeResult(result: ImageBitmap | Blob): void {
  if (result instanceof ImageBitmap) result.close();
}

function defaultWorker(): Worker {
  return new Worker(new URL('./renderer.worker.ts', import.meta.url), { type: 'module' });
}

function cancelled(): AppError {
  return new AppError('E_CANCELLED', 'Slide render cancelled');
}

/**
 * Starts (or wraps) the renderer worker and returns a typed client. Input bitmaps are transferred
 * to the worker (the caller's handle becomes detached); results are transferred back. An abort
 * rejects with `E_CANCELLED` at once and tells the worker to skip (or drop) that render; a result
 * that arrives later is closed and dropped. A worker crash (`error` / `messageerror`) rejects every
 * pending render with `E_INTERNAL`, terminates the worker, and every later render rejects with the
 * same error (create a new client to recover).
 *
 * No backpressure: each render transfers its bitmap at once and the worker queues it, so callers
 * must bound the number of in-flight renders (e.g. a small export batch, visible previews only).
 */
export function createRendererWorkerClient(
  options: RendererWorkerClientOptions,
): RendererWorkerClient {
  const worker = options.worker ?? defaultWorker();
  const pending = new Map<number, Pending>();
  let nextId = 1;
  let disposed = false;
  let broken: AppError | null = null;

  const failAll = (error: AppError): void => {
    const entries = [...pending.values()];
    pending.clear();
    entries.forEach((p) => p.reject(error));
  };

  const breakDown = (error: AppError): void => {
    if (disposed || broken !== null) return;
    broken = error;
    failAll(error);
    worker.terminate();
  };

  worker.addEventListener('message', (event: MessageEvent<unknown>) => {
    const parsed = workerResponseSchema.safeParse(event.data);
    if (!parsed.success) return; // not ours
    const message = parsed.data;
    const entry = pending.get(message.id);
    pending.delete(message.id);
    if (message.type === 'rendered') {
      if (entry === undefined) closeResult(message.result);
      else entry.resolve(message.result);
    } else {
      entry?.reject(deserializeAppError(message.error));
    }
  });
  worker.addEventListener('error', (event: ErrorEvent | Event) => {
    const cause = event instanceof ErrorEvent ? event.message : undefined;
    breakDown(new AppError('E_INTERNAL', 'Renderer worker crashed', { cause }));
  });
  worker.addEventListener('messageerror', () => {
    breakDown(new AppError('E_INTERNAL', 'Renderer worker message could not be decoded'));
  });
  const init: WorkerRequest = { type: 'init', lutUrls: options.lutUrls };
  worker.postMessage(init);

  /** Posts the message built for a new id, transferring `bitmap` (ownership taken). */
  function send(
    bitmap: ImageBitmap,
    signal: AbortSignal | undefined,
    build: (id: number) => WorkerRequest,
  ): Promise<ImageBitmap | Blob> {
    return new Promise<ImageBitmap | Blob>((resolve, reject) => {
      if (disposed || broken !== null || signal?.aborted === true) {
        bitmap.close();
        if (disposed) reject(new AppError('E_INTERNAL', 'Renderer client disposed'));
        else reject(broken ?? cancelled());
        return;
      }
      const id = nextId++;
      const onAbort = (): void => {
        if (!pending.delete(id)) return;
        reject(cancelled());
        const cancel: WorkerRequest = { type: 'cancel', id };
        worker.postMessage(cancel);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const settle = (): void => signal?.removeEventListener('abort', onAbort);
      pending.set(id, {
        resolve: (result) => {
          settle();
          resolve(result);
        },
        reject: (error) => {
          settle();
          reject(error);
        },
      });
      try {
        worker.postMessage(build(id), [bitmap]);
      } catch (error) {
        // e.g. DataCloneError (detached / closed bitmap): the bitmap was not transferred.
        pending.delete(id);
        settle();
        bitmap.close();
        reject(toAppError(error, 'Renderer worker message could not be sent'));
      }
    });
  }

  function render(request: RenderSlideRequest, output: RenderOutput) {
    const { slide, look, size, bitmap } = request;
    return send(bitmap, request.signal, (id) => {
      const message: WorkerRequest = { type: 'render', id, slide, look, size, output, bitmap };
      return message;
    });
  }

  function renderAdjusted(request: RenderAdjustedRequest) {
    const { color, look, size, bitmap } = request;
    return send(bitmap, request.signal, (id) => {
      const message: WorkerRequest = { type: 'renderAdjusted', id, color, look, size, bitmap };
      return message;
    });
  }

  return {
    renderToBitmap: (request) => render(request, 'bitmap') as Promise<ImageBitmap>,
    renderToJpeg: (request) => render(request, 'jpeg') as Promise<Blob>,
    renderAdjusted: (request) => renderAdjusted(request) as Promise<ImageBitmap>,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      failAll(cancelled());
      worker.terminate();
    },
  };
}
