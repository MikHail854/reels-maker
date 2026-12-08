import { IDENTITY_COLOR, type Look, type Slide } from '@trip-pack/core';
import { useMemo, useState } from 'react';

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
  /**
   * «До/после» held (prd 3.20.7): show the slide with the identity colour (look kept). The
   * identity render is a second canvas over the enhanced one, created on the first hold and kept,
   * so toggling never reloads either image.
   */
  readonly before?: boolean;
};

/** Loader of `slideKey` (a JSON slide) with `look`; null without a service. */
function useSlideLoader(slideKey: string | null, look: Look): BitmapLoader | null {
  const service = useMediaService();
  return useMemo<BitmapLoader | null>(() => {
    if (service === null || slideKey === null) return null;
    const parsed = JSON.parse(slideKey) as Slide;
    return (signal) => service.slidePreview(parsed, look, signal);
  }, [service, slideKey, look]);
}

/**
 * A carousel slide rendered with the export path at preview size (prd 3.11.1): same slide
 * framing, colour and look LUT as the exported JPEG. Re-renders only when the slide content or the
 * look changes (not on unrelated plan edits). Clicking opens the full-screen preview (prd 3.11.5).
 * While `before` is set the identity-colour render is shown on top (prd 3.20.7).
 */
export function SlideThumb({
  slide,
  look,
  label,
  onOpen,
  testId = 'slide-open',
  canvasTestId = 'slide-canvas',
  before = false,
}: SlideThumbProps) {
  const [armed, setArmed] = useState(false);
  if (before && !armed) setArmed(true); // derived state: keep the identity canvas once created
  const load = useSlideLoader(JSON.stringify(slide), look);
  const identityKey = armed ? JSON.stringify({ ...slide, color: IDENTITY_COLOR }) : null;
  const loadIdentity = useSlideLoader(identityKey, look);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={label}
      className={TILE_BUTTON}
      data-testid={testId}
      data-before={before}
    >
      <LazyImage load={load} className="block aspect-[4/5] w-full" testId={canvasTestId} />
      {armed && (
        <span
          className={`absolute inset-0 ${before ? 'opacity-100' : 'opacity-0'}`}
          aria-hidden="true"
        >
          <LazyImage
            load={loadIdentity}
            className="block aspect-[4/5] w-full"
            testId={`${canvasTestId}-before`}
          />
        </span>
      )}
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
