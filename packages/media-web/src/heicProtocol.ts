/** Messages between `heic.ts` (pool) and `heic.worker.ts` (libheif). Validated on both sides. */
import type { SerializedAppError } from '@trip-pack/core';

/** Main thread → worker: decode one file (photos only; the worker reads it whole, prd 3.13). */
export type HeicWorkerRequest = {
  readonly type: 'decode';
  readonly id: number;
  readonly file: Blob;
  /** null = primary item; else e.g. the `thmb` item id. */
  readonly itemId: number | null;
  readonly longSidePx: number;
};

/** Worker → main thread. */
export type HeicWorkerResponse =
  | { readonly type: 'decoded'; readonly id: number; readonly bitmap: ImageBitmap }
  | { readonly type: 'failed'; readonly id: number; readonly error: SerializedAppError };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

const isId = (v: unknown): v is number => Number.isSafeInteger(v);

/** Shape check of a request (in the worker). */
export function isHeicWorkerRequest(v: unknown): v is HeicWorkerRequest {
  return (
    isRecord(v) &&
    v.type === 'decode' &&
    isId(v.id) &&
    v.file instanceof Blob &&
    (v.itemId === null || isId(v.itemId)) &&
    typeof v.longSidePx === 'number' &&
    Number.isFinite(v.longSidePx) &&
    v.longSidePx >= 1
  );
}

/** Shape check of a response (on the main thread; the error payload is checked separately). */
export function isHeicWorkerResponse(v: unknown): v is HeicWorkerResponse {
  if (!isRecord(v) || !isId(v.id)) return false;
  if (v.type === 'decoded') return v.bitmap instanceof ImageBitmap;
  return v.type === 'failed' && 'error' in v;
}
