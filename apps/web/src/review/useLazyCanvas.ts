import { isAppError } from '@trip-pack/core';
import { type RefObject, useEffect, useRef, useState } from 'react';

import { reportRunError } from '../pipeline/errors';

/** Load state of a lazy image (exposed as `data-state` for E2E). */
export type LazyState = 'idle' | 'loading' | 'ready' | 'error';

/** Loads an image; must reject with `E_CANCELLED` (or close its bitmap) when `signal` aborts. */
export type BitmapLoader = (signal: AbortSignal) => Promise<ImageBitmap>;

/** Distance (CSS px) around the viewport in which images are loaded and kept. */
const ROOT_MARGIN = '300px';

/**
 * Lazily draws `load`'s bitmap into a `bitmaprenderer` canvas while it is near the viewport (prd
 * §5: lazy thumbnails for trips of up to 3000 photos). Leaving the viewport aborts a pending
 * decode and releases the shown bitmap, so long lists hold only the images around the screen.
 * The bitmap is transferred into the canvas (no copy, no object URL); a bitmap that arrives after
 * an abort is closed. A new `load` (identity) reloads.
 */
export function useLazyCanvas(load: BitmapLoader | null): {
  ref: RefObject<HTMLCanvasElement | null>;
  state: LazyState;
} {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const [state, setState] = useState<LazyState>('idle');

  useEffect(() => {
    const canvas = ref.current;
    if (canvas === null || load === null) return;
    const ctx = canvas.getContext('bitmaprenderer');
    let controller: AbortController | null = null;
    let shown = false;
    let live = true;
    const update = (next: LazyState): void => {
      if (live) setState(next);
    };

    const release = (): void => {
      controller?.abort();
      controller = null;
      if (shown) {
        ctx?.transferFromImageBitmap(null); // frees the bitmap held by the canvas
        shown = false;
        update('idle');
      }
    };

    const start = (): void => {
      if (controller !== null || shown) return;
      const c = new AbortController();
      controller = c;
      update('loading');
      load(c.signal).then(
        (bitmap) => {
          if (c.signal.aborted || ctx === null) {
            bitmap.close();
            return;
          }
          controller = null;
          // A bitmaprenderer canvas keeps its own size (default 300×150) and stretches the bitmap
          // onto it: match the bitmap so the tile shows the slide unstretched (prd 3.22.13.1).
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          ctx.transferFromImageBitmap(bitmap); // takes ownership
          shown = true;
          update('ready');
        },
        (error: unknown) => {
          if (c.signal.aborted) return;
          controller = null;
          if (!isAppError(error) || error.code === 'E_INTERNAL') {
            reportRunError(error, 'review image'); // logged once with an id
          }
          update(isAppError(error) && error.code === 'E_CANCELLED' ? 'idle' : 'error');
        },
      );
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) start();
          else release();
        }
      },
      { rootMargin: ROOT_MARGIN },
    );
    observer.observe(canvas);
    return () => {
      live = false;
      observer.disconnect();
      release();
    };
  }, [load]);

  return { ref, state };
}
