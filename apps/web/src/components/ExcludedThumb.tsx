import { isAppError, type MediaItem } from '@trip-pack/core';
import { useEffect, useRef, useState } from 'react';

import { t } from '../app/i18n/ru';
import { reportRunError } from '../pipeline/errors';
import type { MediaService } from '../review/mediaService';
import { useMediaService } from '../review/useMediaService';
import { FOCUS_RING } from './ui/styles';

type ThumbState = 'idle' | 'loading' | 'ready' | 'failed';

type ExcludedThumbProps = {
  /** The excluded item (undefined when the session does not know it). */
  readonly item: MediaItem | undefined;
  /** False for unreadable files (unsupported / decode failed): never decoded, labelled instead. */
  readonly decode: boolean;
  /** Accessible name (file name + reason). */
  readonly label: string;
  /**
   * `sm` = 48 px (winner of a near-duplicate, processing strip), `md` = 96 px, `fill` = a square
   * filling its grid cell (excluded grid, prd 3.22.9).
   */
  readonly size?: ThumbSize;
  /** Full-screen preview (prd 3.11.5); absent → the tile is not interactive. */
  readonly onOpen?: () => void;
  /**
   * Image service to decode with; default = the session's (`useMediaService`). The processing
   * screen passes the draft's service (no session yet, prd 3.22.5).
   */
  readonly service?: MediaService | null;
};

type ThumbSize = 'sm' | 'md' | 'fill';

const BOX: Readonly<Record<ThumbSize, string>> = {
  sm: 'h-12 w-12',
  md: 'h-24 w-24',
  fill: 'aspect-square w-full',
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
 * Lazy photo thumbnail of an excluded item (prd 3.11.3) or of a draft cover (prd 3.22.5): decodes through the review image service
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
  service: given,
}: ExcludedThumbProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sessionService = useMediaService();
  const service = given === undefined ? sessionService : given;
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
        className={`absolute inset-0 block h-full w-full object-cover ${state === 'ready' ? '' : 'invisible'}`}
      />
      {placeholder !== null && (
        <span className="absolute inset-0 flex items-center justify-center p-1 text-center text-[11px] leading-tight text-soft">
          {placeholder}
        </span>
      )}
    </>
  );
  const frame = `relative block shrink-0 overflow-hidden rounded-ctl bg-sel ${BOX[size]}`;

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
      className={`${frame} cursor-zoom-in ${FOCUS_RING}`}
      data-testid="excluded-thumb"
      data-state={state}
    >
      {content}
    </button>
  );
}
