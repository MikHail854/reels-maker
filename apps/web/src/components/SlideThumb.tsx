import { IDENTITY_COLOR, type Look, type Slide, type SlideFormat } from '@trip-pack/core';
import { type CSSProperties, useMemo, useState } from 'react';

import { t } from '../app/i18n/ru';
import { tileAspect } from '../review/tiles';
import type { BitmapLoader } from '../review/useLazyCanvas';
import { useLazyCanvas } from '../review/useLazyCanvas';
import { useMediaService } from '../review/useMediaService';

const TILE_BUTTON =
  'relative block w-full overflow-hidden rounded-ctl bg-sel focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink';

type LazyImageProps = {
  readonly load: BitmapLoader | null;
  /** Tailwind aspect / fit classes of the canvas. */
  readonly className: string;
  readonly style?: CSSProperties;
  readonly testId: string;
};

/** Lazily loaded canvas (prd §5) with a loading / error overlay. */
function LazyImage({ load, className, style, testId }: LazyImageProps) {
  const { ref, state } = useLazyCanvas(load);
  return (
    <>
      <canvas
        ref={ref}
        className={className}
        style={style}
        data-testid={testId}
        data-state={state}
      />
      {state === 'error' && (
        <span className="absolute inset-0 flex items-center justify-center p-1 text-center text-xs text-soft">
          {t('error.E_DECODE_FAILED')}
        </span>
      )}
    </>
  );
}

type SlideThumbProps = {
  readonly slide: Slide;
  readonly look: Look;
  /** Slide format of the plan (prd 3.22.3): preview render size and tile aspect. */
  readonly format: SlideFormat;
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
  /** Id of a hint describing the button (e.g. how to reorder it, prd 3.22.13.4). */
  readonly describedBy?: string;
  /** `aria-keyshortcuts` of the button (e.g. Alt+←/→ in the strip, prd 3.22.13.4). */
  readonly keyShortcuts?: string;
};

/** Loader of `slideKey` (a JSON slide) with `look` in `format`; null without a service. */
function useSlideLoader(
  slideKey: string | null,
  look: Look,
  format: SlideFormat,
): BitmapLoader | null {
  const service = useMediaService();
  return useMemo<BitmapLoader | null>(() => {
    if (service === null || slideKey === null) return null;
    const parsed = JSON.parse(slideKey) as Slide;
    return (signal) => service.slidePreview(parsed, look, signal, format); // prd 3.22.3
  }, [service, slideKey, look, format]);
}

/**
 * Canvas classes + style of a slide tile (prd 3.22.6.4): the format aspect, or for `original` the
 * photo's oriented aspect within the tile height range (the render is fitted, never cropped).
 */
function useTileStyle(itemId: string, format: SlideFormat) {
  const service = useMediaService();
  const item = service?.item(itemId) ?? null;
  const aspect = tileAspect(format, item?.width, item?.height);
  const fit = format === 'original' ? 'object-contain' : 'object-cover';
  return { className: `block w-full ${fit}`, style: { aspectRatio: String(aspect) } };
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
  format,
  label,
  onOpen,
  testId = 'slide-open',
  canvasTestId = 'slide-canvas',
  before = false,
  describedBy,
  keyShortcuts,
}: SlideThumbProps) {
  const [armed, setArmed] = useState(false);
  if (before && !armed) setArmed(true); // derived state: keep the identity canvas once created
  const load = useSlideLoader(JSON.stringify(slide), look, format);
  const identityKey = armed ? JSON.stringify({ ...slide, color: IDENTITY_COLOR }) : null;
  const loadIdentity = useSlideLoader(identityKey, look, format);
  const tile = useTileStyle(slide.itemId, format);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={label}
      aria-describedby={describedBy}
      aria-keyshortcuts={keyShortcuts}
      className={TILE_BUTTON}
      data-testid={testId}
      data-before={before}
      data-format={format}
    >
      <LazyImage load={load} {...tile} testId={canvasTestId} />
      {armed && (
        <span
          className={`absolute inset-0 ${before ? 'opacity-100' : 'opacity-0'}`}
          aria-hidden="true"
        >
          <LazyImage load={loadIdentity} {...tile} testId={`${canvasTestId}-before`} />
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
