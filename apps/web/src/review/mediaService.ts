/**
 * Image service of the review screen (prd 3.11.1, 3.11.5, §5): photo thumbnails, carousel slide
 * previews rendered with the export path at preview size, and screen-size decodes of originals for
 * the full-screen preview. One service per ingest (the picked files); disposed with the store's
 * resources (`trackResource`: cancel, reset, new run).
 *
 * - Thumbnails use the tier-1 decode of media-web (embedded EXIF / HEIF thumbnail when usable).
 * - Slide previews: the original decoded at `decodeSizePx(slide, …, PREVIEW_SIZE)` (HEIC through
 *   the media-web decoder, else the browser with EXIF orientation applied once, as in export) and
 *   rendered by the render-web worker with the same slide + look + LUT as the export (prd 3.12.1).
 * - Full images: the original fitted to the requested size (screen size, prd 3.11.5).
 * Each kind has its own bounded lane; an aborted request leaves its lane at once (off-screen tiles
 * cancel their decodes). Every returned `ImageBitmap` belongs to the caller.
 */
import { AppError, type Look, type MediaItem, type PhotoItem, type Slide } from '@trip-pack/core';
import { createBrowserDecodeSource, decodeSizePx, exportSourcesFrom } from '@trip-pack/export-web';
import { createHeicDecoder, decodeTier1, type HeicDecoder, Semaphore } from '@trip-pack/media-web';
import {
  createRendererWorkerClient,
  type OutputSize,
  type RendererWorkerClient,
} from '@trip-pack/render-web';

import { heicNativeOnce } from '../export/heicNative';
import { LUT_URLS } from '../export/lutUrls';

/** Slide preview size: 4:5 (prd 3.8.1), ≈ 2× a 180 CSS px card. */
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

/** Review image service (see the module comment). */
export type MediaService = {
  /** The trip item (oriented `width`/`height`, file name), null for unknown ids. */
  item(itemId: string): MediaItem | null;
  /** Photo thumbnail, long side ≤ {@link THUMB_LONG_SIDE_PX}. */
  thumbnail(itemId: string, signal: AbortSignal): Promise<ImageBitmap>;
  /** Slide rendered like the export, at {@link PREVIEW_SIZE} (prd 3.11.1). */
  slidePreview(slide: Slide, look: Look, signal: AbortSignal): Promise<ImageBitmap>;
  /** Original fitted into `target` (never upscaled, long side ≤ {@link FULL_MAX_LONG_SIDE_PX}). */
  image(itemId: string, target: OutputSize, signal: AbortSignal): Promise<ImageBitmap>;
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
    return (await decoder.decode(file, longSidePx, { signal })).bitmap;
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
        return result.bitmap;
      }),
    slidePreview: (slide, look, signal) =>
      run(lanes.slide, signal, async (s) => {
        const { item } = photo(slide.itemId);
        const target = decodeSizePx(slide, item.width, item.height, PREVIEW_SIZE);
        const bitmap = await decodeOriented(slide.itemId, target, s);
        renderer ??= createRendererWorkerClient({ lutUrls: LUT_URLS });
        // The client takes ownership of `bitmap` (closed on success, error and abort).
        return renderer.renderToBitmap({ slide, bitmap, look, size: PREVIEW_SIZE, signal: s });
      }),
    image: (itemId, target, signal) =>
      run(lanes.full, signal, (s) => decodeOriented(itemId, capped(target), s)),
    dispose() {
      if (life.signal.aborted) return;
      life.abort();
      renderer?.dispose();
      renderer = null;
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
