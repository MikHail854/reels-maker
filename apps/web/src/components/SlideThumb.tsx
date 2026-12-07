import type { Look, Slide } from '@trip-pack/core';
import { useMemo } from 'react';

import { t } from '../app/i18n/ru';
import type { BitmapLoader } from '../review/useLazyCanvas';
import { useLazyCanvas } from '../review/useLazyCanvas';
import { useMediaService } from '../review/useMediaService';

const TILE_BUTTON =
  'relative block w-full overflow-hidden rounded-md bg-neutral-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';

type LazyImageProps = {
  readonly load: BitmapLoader | null;
  /** Tailwind aspect / fit classes of the canvas. */
  readonly className: string;
  readonly testId: string;
};

/** Lazily loaded canvas (prd §5) with a loading / error overlay. */
function LazyImage({ load, className, testId }: LazyImageProps) {
  const { ref, state } = useLazyCanvas(load);
  return (
    <>
      <canvas ref={ref} className={className} data-testid={testId} data-state={state} />
      {state === 'error' && (
        <span className="absolute inset-0 flex items-center justify-center p-1 text-center text-xs text-red-800">
          {t('error.E_DECODE_FAILED')}
        </span>
      )}
    </>
  );
}

type SlideThumbProps = {
  readonly slide: Slide;
  readonly look: Look;
  /** Accessible name of the button (e.g. «Слайд 2 из 10»). */
  readonly label: string;
  readonly onOpen: () => void;
  /** Test ids of the button and its canvas (defaults: `slide-open`, `slide-canvas`). */
  readonly testId?: string;
  readonly canvasTestId?: string;
};

/**
 * A carousel slide rendered with the export path at preview size (prd 3.11.1): same slide
 * framing, colour and look LUT as the exported JPEG. Re-renders only when the slide content or the
 * look changes (not on unrelated plan edits). Clicking opens the full-screen preview (prd 3.11.5).
 */
export function SlideThumb({
  slide,
  look,
  label,
  onOpen,
  testId = 'slide-open',
  canvasTestId = 'slide-canvas',
}: SlideThumbProps) {
  const service = useMediaService();
  const slideKey = JSON.stringify(slide);
  const load = useMemo<BitmapLoader | null>(() => {
    if (service === null) return null;
    const parsed = JSON.parse(slideKey) as Slide;
    return (signal) => service.slidePreview(parsed, look, signal);
  }, [service, slideKey, look]);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={label}
      className={TILE_BUTTON}
      data-testid={testId}
    >
      <LazyImage load={load} className="block aspect-[4/5] w-full" testId={canvasTestId} />
    </button>
  );
}

type PhotoThumbProps = {
  readonly itemId: string;
  readonly label: string;
  readonly onOpen: () => void;
  readonly testId?: string;
};

/** Square photo thumbnail (tier-1 decode, lazy); clicking opens the full-screen preview. */
export function PhotoThumb({ itemId, label, onOpen, testId = 'photo-open' }: PhotoThumbProps) {
  const service = useMediaService();
  const load = useMemo<BitmapLoader | null>(
    () => (service === null ? null : (signal) => service.thumbnail(itemId, signal)),
    [service, itemId],
  );
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={label}
      className={TILE_BUTTON}
      data-testid={testId}
      data-item-id={itemId}
    >
      <LazyImage
        load={load}
        className="block aspect-square w-full object-cover"
        testId="photo-canvas"
      />
    </button>
  );
}
