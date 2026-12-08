/**
 * Slide renderer worker: owns one {@link SlideRenderer} (WebGL2 on an OffscreenCanvas) and answers
 * the typed protocol of `protocol.ts`. Use it through `createRendererWorkerClient`.
 *
 * Messages are handled in order: `init` (LUT URLs) must come first; each `render` (slide) or
 * `renderAdjusted` (full-frame photo with a colour, always a bitmap) transfers its
 * input ImageBitmap here and the worker closes it when the render settles; the result
 * (ImageBitmap or JPEG Blob) is transferred back. `cancel` aborts a render: a queued one is skipped
 * (bitmap closed), a running one is answered with `E_CANCELLED` after its draw. Unexpected errors
 * become `E_INTERNAL`.
 */
import { AppError, safeParseWith, serializeAppError, toAppError } from '@trip-pack/core';

import { createLutLoader } from './lutLoader';
import { type RenderOutput, type WorkerResponse, workerRequestSchema } from './protocol';
import { type RenderSlideRequest, SlideRenderer, adjustedSlideRequest } from './renderSlide';

let renderer: SlideRenderer | null = null;
const inFlight = new Map<number, AbortController>();

function post(message: WorkerResponse): void {
  const transfer =
    message.type === 'rendered' && message.result instanceof ImageBitmap ? [message.result] : [];
  self.postMessage(message, { transfer });
}

function rejectInvalid(data: unknown, error: AppError): void {
  const raw = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  if (raw.bitmap instanceof ImageBitmap) raw.bitmap.close();
  if (typeof raw.id === 'number')
    post({ type: 'failed', id: raw.id, error: serializeAppError(error) });
}

/** Runs one render on the worker's renderer; takes ownership of `request.bitmap`. */
async function render(
  id: number,
  request: Omit<RenderSlideRequest, 'signal'>,
  output: RenderOutput,
): Promise<void> {
  const controller = new AbortController();
  inFlight.set(id, controller);
  try {
    if (renderer === null) {
      request.bitmap.close();
      throw new AppError('E_INTERNAL', 'Renderer worker is not initialized');
    }
    const withSignal: RenderSlideRequest = { ...request, signal: controller.signal };
    const result =
      output === 'bitmap'
        ? await renderer.renderToBitmap(withSignal)
        : await renderer.renderToJpeg(withSignal);
    post({ type: 'rendered', id, result });
  } catch (error) {
    post({ type: 'failed', id, error: serializeAppError(toAppError(error)) });
  } finally {
    inFlight.delete(id);
  }
}

self.addEventListener('message', (event: MessageEvent<unknown>) => {
  const parsed = safeParseWith(workerRequestSchema, event.data, 'RendererWorkerRequest');
  if (!parsed.ok) {
    rejectInvalid(event.data, parsed.error);
    return;
  }
  const message = parsed.value;
  switch (message.type) {
    case 'init':
      renderer?.dispose();
      renderer = new SlideRenderer({ loadLut: createLutLoader(message.lutUrls) });
      return;
    case 'render':
      void render(
        message.id,
        { slide: message.slide, bitmap: message.bitmap, look: message.look, size: message.size },
        message.output,
      );
      return;
    case 'renderAdjusted': {
      // prd 3.20.7: the full-frame slide the in-thread `renderAdjusted` renders (same path)
      const { slide, bitmap, look, size } = adjustedSlideRequest(message);
      void render(message.id, { slide, bitmap, look, size }, 'bitmap');
      return;
    }
    case 'cancel':
      inFlight.get(message.id)?.abort();
      return;
    case 'dispose':
      inFlight.forEach((controller) => controller.abort());
      renderer?.dispose();
      renderer = null;
      return;
  }
});
