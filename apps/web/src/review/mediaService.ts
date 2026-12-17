/**
 * Image service of the review screen (prd 3.11.1, 3.11.5, §5): photo thumbnails, carousel slide
 * previews rendered with the export path at preview size, and screen-size decodes of originals for
 * the full-screen preview. One service per ingest (the picked files); disposed with the store's
 * resources (`trackResource`: cancel, reset, new run).
 *
 * - Thumbnails use the tier-1 decode of media-web (embedded EXIF / HEIF thumbnail when usable).
 * - Slide previews: at render-web `previewSizeFor` (width 360, the plan format's aspect, prd 3.22.3),
 *   the original decoded at `decodeSizePx(slide, …, size)` (HEIC through
 *   the media-web decoder, else the browser with EXIF orientation applied once, as in export) and
 *   rendered by the render-web worker with the same slide + look + LUT as the export (prd 3.12.1).
 * - Full images: the original fitted to the requested size (screen size, prd 3.11.5); with an
 *   `adjust` (the slides viewer, prd 3.20.7) the fitted original is rendered full frame with the
 *   slide colour + look by the same renderer.
 * - Decoded originals of slides and of the slides viewer are kept in small LRU caches (keyed by
 *   item and decode size, not by colour), so a colour-only change (enhance switches, strength,
 *   «До/после», prd 3.20.5–3.20.7) re-renders without decoding the file again.
 * Each kind has its own bounded lane; an aborted request leaves its lane at once (off-screen tiles
 * cancel their decodes). Every returned `ImageBitmap` belongs to the caller and has the orientation
 * baked in ({@link uprightBitmap}), so any canvas can show it.
 */
import {
  AppError,
  type Look,
  type MediaItem,
  type PhotoItem,
  SLIDE_FORMAT_DEFAULT,
  type Slide,
  type SlideColor,
  type SlideFormat,
} from '@trip-pack/core';
import { createBrowserDecodeSource, decodeSizePx, exportSourcesFrom } from '@trip-pack/export-web';
import { createHeicDecoder, decodeTier1, type HeicDecoder, Semaphore } from '@trip-pack/media-web';
import {
  createRendererWorkerClient,
  type OutputSize,
  previewSizeFor,
  type RendererWorkerClient,
} from '@trip-pack/render-web';

import { heicNativeOnce } from '../export/heicNative';
import { LUT_URLS } from '../export/lutUrls';
import { uprightBitmap } from './uprightBitmap';

/**
 * Slide preview size of the default 4:5 format (prd 3.8.1), ≈ 2× a 180 CSS px card. Other formats:
 * render-web `previewSizeFor` (width 360, same aspect; prd 3.22.3).
 */
export const PREVIEW_SIZE: OutputSize = Object.freeze({ widthPx: 360, heightPx: 450 });

/** Thumbnail long side = the tier-1 size (prd 3.2.1). */
export const THUMB_LONG_SIDE_PX = 256;

/**
 * Largest decode of an original for the zoomed preview; bounds memory (≈ 64 MB RGBA) and stays
 * within mobile canvas limits (engineering value).
 */
export const FULL_MAX_LONG_SIDE_PX = 4096;

/** In-flight decodes per lane (§5: bounded decode concurrency; engineering values). */
const THUMB_CONCURRENCY = 4;
const SLIDE_CONCURRENCY = 2; // = export render concurrency
const FULL_CONCURRENCY = 1;

/**
 * Decoded originals kept for colour-only re-renders (engineering values): a slide source is at
 * least the 360×450 preview (≈ 0.65 MB RGBA), larger for tight crops; the viewer keeps only the
 * screen-size decode of the shown photo (zoomed decodes, up to 4096 px, are never cached) and
 * {@link MediaService.releaseViewerSources} drops it when the viewer closes.
 */
const SLIDE_SOURCE_CACHE = 24;
const FULL_SOURCE_CACHE = 1;

/** Long side of the device screen in device px: larger viewer decodes are not cached. */
function screenLongSidePx(): number {
  const dpr = typeof devicePixelRatio === 'number' ? devicePixelRatio : 1;
  return Math.max(screen.width, screen.height) * dpr;
}

/** Colour + look of a full-frame adjusted render (slides viewer, prd 3.20.7). */
export type ImageAdjust = { readonly color: SlideColor; readonly look: Look };

/**
 * Small LRU of decoded bitmaps; `take` answers a copy owned by the caller, the cached bitmap stays
 * until evicted or cleared (then closed).
 */
type BitmapCache = {
  take(key: string, decode: () => Promise<ImageBitmap>): Promise<ImageBitmap>;
  clear(): void;
};

function bitmapCache(capacity: number, life: AbortSignal): BitmapCache {
  const entries = new Map<string, ImageBitmap>();
  const store = (key: string, decoded: ImageBitmap): ImageBitmap => {
    const existing = entries.get(key); // a concurrent decode of the same key won
    if (existing !== undefined) {
      decoded.close();
      return existing;
    }
    entries.set(key, decoded);
    for (const [old, value] of entries) {
      if (entries.size <= capacity) break;
      value.close();
      entries.delete(old);
    }
    return decoded;
  };
  return {
    async take(key, decode) {
      let bitmap = entries.get(key);
      if (bitmap === undefined) {
        const decoded = await decode();
        if (life.aborted) {
          decoded.close(); // disposed meanwhile: nothing may stay cached
          throw cancelled();
        }
        bitmap = store(key, decoded);
      } else {
        entries.delete(key);
        entries.set(key, bitmap); // most recently used last
      }
      return createImageBitmap(bitmap).catch((error: unknown) => {
        if (life.aborted) throw cancelled(); // closed by dispose meanwhile
        throw error;
      });
    },
    clear() {
      for (const bitmap of entries.values()) bitmap.close();
      entries.clear();
    },
  };
}

/** Review image service (see the module comment). */
export type MediaService = {
  /** The trip item (oriented `width`/`height`, file name), null for unknown ids. */
  item(itemId: string): MediaItem | null;
  /** Photo thumbnail, long side ≤ {@link THUMB_LONG_SIDE_PX}. */
  thumbnail(itemId: string, signal: AbortSignal): Promise<ImageBitmap>;
  /**
   * Slide rendered like the export (prd 3.11.1) at the preview size of `format` (the plan's slide
   * format, default 4:5 → {@link PREVIEW_SIZE}): width 360, the format aspect or, for `original`,
   * the photo's own aspect (prd 3.22.3).
   */
  slidePreview(
    slide: Slide,
    look: Look,
    signal: AbortSignal,
    format?: SlideFormat,
  ): Promise<ImageBitmap>;
  /**
   * Original fitted into `target` (never upscaled, long side ≤ {@link FULL_MAX_LONG_SIDE_PX});
   * with `adjust`, rendered full frame with that colour and look (prd 3.20.7) at the same size.
   */
  image(
    itemId: string,
    target: OutputSize,
    signal: AbortSignal,
    adjust?: ImageAdjust,
  ): Promise<ImageBitmap>;
  /** Closes the viewer's cached decodes (call when the full-screen viewer closes). */
  releaseViewerSources(): void;
  /** Aborts every request, terminates the renderer and HEIC workers. Idempotent. */
  dispose(): void;
  readonly disposed: boolean;
};

function cancelled(): AppError {
  return new AppError('E_CANCELLED', 'Review image request cancelled');
}

function capped(target: OutputSize): OutputSize {
  const k = Math.min(1, FULL_MAX_LONG_SIDE_PX / Math.max(target.widthPx, target.heightPx));
  return {
    widthPx: Math.max(1, Math.round(target.widthPx * k)),
    heightPx: Math.max(1, Math.round(target.heightPx * k)),
  };
}

/** Creates the service over the trip's items and original files (read-only, prd 3.12.5). */
export function createMediaService(
  items: ReadonlyArray<MediaItem>,
  files: ReadonlyMap<string, File>,
): MediaService {
  const sources = exportSourcesFrom(items, files);
  const byId = new Map(items.map((i) => [i.id, i]));
  const browser = createBrowserDecodeSource(sources);
  const life = new AbortController();
  const lanes = {
    thumb: new Semaphore(THUMB_CONCURRENCY),
    slide: new Semaphore(SLIDE_CONCURRENCY),
    full: new Semaphore(FULL_CONCURRENCY),
  };
  let heic: Promise<HeicDecoder> | null = null;
  let renderer: RendererWorkerClient | null = null;
  const slideSources = bitmapCache(SLIDE_SOURCE_CACHE, life.signal);
  const fullSources = bitmapCache(FULL_SOURCE_CACHE, life.signal);
  const sizeKey = (itemId: string, size: OutputSize): string =>
    `${itemId}@${String(size.widthPx)}x${String(size.heightPx)}`;
  const rendererClient = (): RendererWorkerClient =>
    (renderer ??= createRendererWorkerClient({ lutUrls: LUT_URLS }));

  const heicDecoder = (): Promise<HeicDecoder> =>
    (heic ??= heicNativeOnce().then((native) => {
      const decoder = createHeicDecoder({ heicNative: native });
      if (life.signal.aborted) {
        decoder.dispose();
        throw cancelled();
      }
      return decoder;
    }));

  function photo(itemId: string): { item: PhotoItem; file: File } {
    const item = byId.get(itemId);
    const file = files.get(itemId);
    if (item === undefined || file === undefined) {
      throw new AppError('E_INTERNAL', 'Review image source missing', { details: { itemId } });
    }
    if (item.kind !== 'photo') {
      // Videos have no photo preview here (posters are MVP-2 UI); shown as "cannot read".
      throw new AppError('E_DECODE_FAILED', 'Not a photo', { details: { itemId } });
    }
    return { item, file };
  }

  async function run<T>(
    lane: Semaphore,
    signal: AbortSignal,
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const combined = AbortSignal.any([signal, life.signal]);
    const release = await lane.acquire(combined);
    try {
      return await work(combined);
    } finally {
      release();
    }
  }

  async function decodeOriented(
    itemId: string,
    target: OutputSize,
    signal: AbortSignal,
  ): Promise<ImageBitmap> {
    const { item, file } = photo(itemId);
    if (item.format !== 'heic') return browser(itemId, target, signal);
    const decoder = await heicDecoder();
    const longSidePx = Math.max(target.widthPx, target.heightPx);
    return (await decoder.decode(file, longSidePx, { signal, quality: 'high' })).bitmap;
  }

  return {
    item: (itemId) => byId.get(itemId) ?? null,
    thumbnail: (itemId, signal) =>
      run(lanes.thumb, signal, async (s) => {
        const { item, file } = photo(itemId);
        const decoder = item.format === 'heic' ? await heicDecoder() : undefined;
        const src = { file, format: item.format, widthPx: item.width, heightPx: item.height };
        const result = await decodeTier1(src, {
          signal: s,
          heic: decoder,
          tier1LongSidePx: THUMB_LONG_SIDE_PX,
        });
        return item.format === 'heic' ? result.bitmap : uprightBitmap(result.bitmap);
      }),
    slidePreview: (slide, look, signal, format = SLIDE_FORMAT_DEFAULT) =>
      run(lanes.slide, signal, async (s) => {
        const { item } = photo(slide.itemId);
        const source = { widthPx: item.width, heightPx: item.height };
        const size = previewSizeFor(slide, source, format); // prd 3.22.3
        const target = decodeSizePx(slide, item.width, item.height, size);
        const bitmap = await slideSources.take(sizeKey(slide.itemId, target), () =>
          decodeOriented(slide.itemId, target, s),
        );
        // The client takes ownership of `bitmap` (closed on success, error and abort).
        const request = { slide, bitmap, look, size, signal: s };
        return rendererClient().renderToBitmap(request);
      }),
    image: (itemId, target, signal, adjust) =>
      run(lanes.full, signal, async (s) => {
        const size = capped(target);
        if (adjust === undefined) {
          const decoded = await decodeOriented(itemId, size, s);
          return photo(itemId).item.format === 'heic' ? decoded : uprightBitmap(decoded);
        }
        const cacheable = Math.max(size.widthPx, size.heightPx) <= screenLongSidePx();
        const bitmap = cacheable
          ? await fullSources.take(sizeKey(itemId, size), () => decodeOriented(itemId, size, s))
          : await decodeOriented(itemId, size, s); // zoomed: too large to keep
        // renderAdjusted stretches onto `size`: use the fitted bitmap's own size (aspect kept).
        const fitted = { widthPx: bitmap.width, heightPx: bitmap.height };
        const { color, look } = adjust;
        // Takes ownership of `bitmap`.
        return rendererClient().renderAdjusted({ bitmap, color, look, size: fitted, signal: s });
      }),
    releaseViewerSources() {
      fullSources.clear();
    },
    dispose() {
      if (life.signal.aborted) return;
      life.abort();
      renderer?.dispose();
      renderer = null;
      slideSources.clear();
      fullSources.clear();
      void heic?.then(
        (d) => {
          d.dispose();
        },
        () => undefined,
      );
    },
    get disposed() {
      return life.signal.aborted;
    },
  };
}

type Current = {
  readonly files: ReadonlyMap<string, File>;
  readonly service: MediaService;
  readonly untrack: () => void;
};

let current: Current | null = null;

/**
 * The service of the session's ingest: reused across plan rebuilds and edits (same files),
 * replaced on a new ingest; registered with `track` so cancel / reset / a new run dispose it.
 */
export function mediaServiceFor(
  session: {
    readonly items: ReadonlyArray<MediaItem>;
    readonly ingest: { readonly files: ReadonlyMap<string, File> };
  },
  track: (dispose: () => void) => () => void,
): MediaService {
  const files = session.ingest.files;
  if (current !== null && current.files === files && !current.service.disposed) {
    return current.service;
  }
  if (current !== null) {
    current.untrack();
    current.service.dispose();
  }
  const service = createMediaService(session.items, files);
  const untrack = track(() => {
    service.dispose();
  });
  current = { files, service, untrack };
  return service;
}
