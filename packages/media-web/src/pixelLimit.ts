/**
 * Pixel limits against decompression bombs (prd 3.26.1): a file of a few KB may declare gigapixels
 * and the browser allocates 4 bytes for each before any of our code sees the image.
 */
import { AppError, MAX_PHOTO_PIXELS } from '@trip-pack/core';

import { Semaphore } from './async';
import { LARGE_PHOTO_PIXELS } from './decodeConstants';

/**
 * Rejects a declared image size over {@link MAX_PHOTO_PIXELS}. Call it before decoding.
 *
 * @throws AppError `E_FILE_TOO_LARGE` (item excluded as `unsupported`)
 */
export function assertPhotoPixels(size: {
  readonly widthPx: number;
  readonly heightPx: number;
}): void {
  const pixels = size.widthPx * size.heightPx;
  if (pixels <= MAX_PHOTO_PIXELS) return;
  throw new AppError('E_FILE_TOO_LARGE', 'Photo exceeds the pixel limit', {
    details: { widthPx: size.widthPx, heightPx: size.heightPx, limitPixels: MAX_PHOTO_PIXELS },
  });
}

const LARGE_DECODE_SLOT = new Semaphore(1);

/**
 * Photos over {@link LARGE_PHOTO_PIXELS} are decoded one at a time per thread (prd 3.26.1): waits for
 * the slot and returns its release; a smaller photo passes at once.
 *
 * @throws AppError `E_CANCELLED` when `signal` aborts while waiting
 */
export async function largeDecodeSlot(
  size: { readonly widthPx: number; readonly heightPx: number },
  signal: AbortSignal | undefined,
): Promise<() => void> {
  if (size.widthPx * size.heightPx <= LARGE_PHOTO_PIXELS) return () => undefined;
  return LARGE_DECODE_SLOT.acquire(signal);
}
