import { isAppError, type MediaItem } from '@trip-pack/core';
import { useEffect, useRef, useState } from 'react';

import { t } from '../app/i18n/ru';
import { reportRunError } from '../pipeline/errors';
import { useMediaService } from '../review/useMediaService';

type ThumbState = 'idle' | 'loading' | 'ready' | 'failed';

type ExcludedThumbProps = {
  /** The excluded item (undefined when the session does not know it). */
  readonly item: MediaItem | undefined;
  /** False for unreadable files (unsupported / decode failed): never decoded, labelled instead. */
  readonly decode: boolean;
  /** Accessible name (file name + reason). */
  readonly label: string;
  /** `sm` = the small winner tile of a near-duplicate. */
  readonly size?: 'md' | 'sm';
  /** Full-screen preview (prd 3.11.5); absent → the tile is not interactive. */
  readonly onOpen?: () => void;
};

/** Distance from the viewport at which a tile starts decoding. */
const PRELOAD_MARGIN = '200px';

/** Draws `bitmap` into `canvas` at its own size and closes it (ownership taken). */
function paint(canvas: HTMLCanvasElement, bitmap: ImageBitmap): void {
  try {
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }
}

/**
 * Lazy thumbnail of an excluded item (prd 3.11.3): decodes through the review image service
 * (`useMediaService().thumbnail`: tier-1 decode, bounded lane, shared HEIC workers) once the tile
 * nears the viewport, paints into a canvas and closes the bitmap at once (no object
 * URLs to revoke); an unmount aborts a pending decode. Videos and unreadable files get a label.
 */
export function ExcludedThumb({
  item,
  decode,
  label,
  size = 'md',
  onOpen,
}: ExcludedThumbProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const service = useMediaService();
  const [state, setState] = useState<ThumbState>('idle');
  const photo = item?.kind === 'photo' && decode;
  const itemId = item?.id ?? null;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!photo || itemId === null || service === null || canvas === null) return;
    const controller = new AbortController();
    const start = (): void => {
      setState('loading');
      service
        .thumbnail(itemId, controller.signal)
        .then((bitmap) => {
          if (controller.signal.aborted) {
            bitmap.close();
            return;
          }
          paint(canvas, bitmap);
          setState('ready');
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          const expected = isAppError(error) && error.code !== 'E_INTERNAL';
          if (!expected) reportRunError(error, 'excluded thumbnail'); // logged once with an id
          setState('failed');
        });
    };
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        observer.disconnect();
        start();
      },
      { rootMargin: PRELOAD_MARGIN },
    );
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      controller.abort();
    };
  }, [photo, itemId, service]);

  const box = size === 'sm' ? 'h-12 w-12' : 'h-24 w-24';
  const placeholder = !photo
    ? item?.kind === 'video'
      ? t('excluded.thumb.video')
      : t('excluded.thumb.none')
    : state === 'failed'
      ? t('excluded.thumb.none')
      : null;
  const content = (
    <>
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className={`h-full w-full object-cover ${state === 'ready' ? '' : 'invisible'}`}
      />
      {placeholder !== null && (
        <span className="absolute inset-0 flex items-center justify-center p-1 text-center text-[10px] leading-tight text-neutral-600">
          {placeholder}
        </span>
      )}
    </>
  );
  const frame = `relative block shrink-0 overflow-hidden rounded-md bg-neutral-200 ${box}`;

  if (onOpen === undefined) {
    return (
      <span role="img" aria-label={label} className={frame} data-state={state}>
        {content}
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={label}
      className={`${frame} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600`}
      data-testid="excluded-thumb"
      data-state={state}
    >
      {content}
    </button>
  );
}
