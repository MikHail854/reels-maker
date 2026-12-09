import {
  AppError,
  type Look,
  type LutId,
  type Rect,
  SLIDE_FORMAT_DEFAULT,
  type Slide,
  type SlideColor,
  type SlideFormat,
  formatAspect,
  lookPreset,
  toAppError,
} from '@trip-pack/core';

import {
  EXPORT_MAX_LONG_SIDE_PX,
  EXPORT_MAX_WIDTH_PX,
  EXPORT_MIN_WIDTH_PX,
  EXPORT_WIDTH_STEP_PX,
  EXPORT_WIDTH_STEPS_PX,
  JPEG_QUALITY,
  MAX_OUTPUT_SIDE_PX,
  PREVIEW_MAX_LONG_SIDE_PX,
  PREVIEW_WIDTH_PX,
} from './constants';
import { type CubeLut, parseCube } from './gl/cubeParser';
import { isContextLostError } from './gl/glUtil';
import { GlSlideRenderer } from './gl/renderer';

/**
 * Output size in px. Preview uses {@link previewSizeFor}, export {@link exportSizeFor} (prd 3.17.1,
 * prd 3.22.3).
 */
export type OutputSize = {
  readonly widthPx: number;
  readonly heightPx: number;
};

/**
 * Loads the `.cube` text of a look LUT (`@trip-pack/assets/luts/<id>.cube`). Called at most once
 * per id while it succeeds (the parsed LUT is cached); never called for `natural`.
 */
export type LutLoader = (id: LutId) => Promise<string>;

/** Creates the OffscreenCanvas a renderer draws into (injectable for tests). */
export type CanvasFactory = () => OffscreenCanvas;

/** Options of {@link SlideRenderer}. */
export type SlideRendererOptions = {
  readonly loadLut: LutLoader;
  readonly createCanvas?: CanvasFactory;
};

/**
 * One slide render request: the Slide decides framing and colour (prd 3.8, computed in core); the
 * renderer only executes it.
 */
export type RenderSlideRequest = {
  readonly slide: Slide;
  /**
   * Oriented source image (EXIF orientation applied once, e.g. `imageOrientation: 'from-image'`).
   * **Ownership is taken:** the bitmap is closed when the call settles (success, error or abort).
   *
   * Decode it no larger than needed: callers (export, preview) should pass `resizeWidth` /
   * `resizeHeight` to `createImageBitmap` from {@link requiredSourceSizePx} — a full 12 MP bitmap
   * per export slide wastes memory and upload time. Colour-space conversion and premultiplication
   * are decided by those `createImageBitmap` options (WebGL ignores its UNPACK flags for bitmaps).
   */
  readonly bitmap: ImageBitmap;
  /** Trip look (prd 3.8.7); the same for every slide of the trip. */
  readonly look: Look;
  readonly size: OutputSize;
  readonly signal?: AbortSignal;
};

/**
 * Full-frame render of a photo with a colour (prd 3.20.7: the slide viewer shows the photo with
 * its enhanced colour, full frame, screen size, through the same renderer as the slides).
 */
export type RenderAdjustedRequest = {
  /**
   * Oriented source image, as in {@link RenderSlideRequest.bitmap}. **Ownership is taken:** closed
   * when the call settles.
   */
  readonly bitmap: ImageBitmap;
  /** The slide's colour (prd 3.20.2; strength and on/off already folded in by core). */
  readonly color: SlideColor;
  /** Trip look (prd 3.8.7). */
  readonly look: Look;
  /**
   * Output size; the whole frame is stretched onto it, so pass the bitmap's aspect (e.g. the
   * bitmap's own size when it was decoded at screen size).
   */
  readonly size: OutputSize;
  readonly signal?: AbortSignal;
};

/** Item id of the internal slide behind {@link SlideRenderer.renderAdjusted} (dev warnings only). */
const ADJUSTED_ITEM_ID = 'adjusted';

const FULL_FRAME: Rect = Object.freeze({ x: 0, y: 0, w: 1, h: 1 });

/** {@link RenderAdjustedRequest} as the full-frame `crop` slide it is rendered as. */
export function adjustedSlideRequest(request: RenderAdjustedRequest): RenderSlideRequest {
  const { bitmap, color, look, size, signal } = request;
  const slide: Slide = { itemId: ADJUSTED_ITEM_ID, mode: 'crop', crop: FULL_FRAME, color };
  return signal === undefined
    ? { slide, bitmap, look, size }
    : { slide, bitmap, look, size, signal };
}

const defaultCanvas: CanvasFactory = () => new OffscreenCanvas(1, 1);

/** Relative tolerance of the crop-window vs output aspect check (dev warning only). */
const CROP_ASPECT_TOLERANCE = 0.01;

/** Aspect used when an `original` slide's source size is unusable: the default format (prd 3.22.3). */
const FALLBACK_ASPECT = formatAspect(SLIDE_FORMAT_DEFAULT) ?? 4 / 5;

/** Absorbs floating-point noise before rounding up (1080 / 0.6 must give 1800, not 1801). */
const SIZE_EPSILON_PX = 1e-6;

/**
 * Smallest oriented source size (px) that still renders `slide` at `size` without upscaling.
 *
 * - `crop`: the crop window maps onto the whole output → `ceil(size / crop)` per axis.
 * - `fit`: the whole image is contained in the output (prd 3.8.5: output width; a source taller
 *   than the output is scaled to the output height) → the output size itself as a bounding box.
 *
 * Decode with a uniform scale (aspect preserved, never upscaled), `r = required / source` per axis:
 * - `crop`: `min(1, max(rW, rH))` — both axes must reach the required size (the ratios agree up to
 *   rounding; `min` could undershoot by ~1 px);
 * - `fit`: `min(1, min(rW, rH))` — the required size is a bounding box.
 */
export function requiredSourceSizePx(slide: Slide, size: OutputSize): OutputSize {
  if (slide.mode === 'fit') return { widthPx: size.widthPx, heightPx: size.heightPx };
  const need = (outPx: number, share: number): number => Math.ceil(outPx / share - SIZE_EPSILON_PX);
  return { widthPx: need(size.widthPx, slide.crop.w), heightPx: need(size.heightPx, slide.crop.h) };
}

/** Pixel aspect `w/h` of what a slide shows: the crop window (`crop`) or the whole source (`fit`). */
function slideSourceAspect(slide: Pick<Slide, 'mode' | 'crop'>, source: OutputSize): number {
  return slide.mode === 'crop'
    ? (slide.crop.w * source.widthPx) / (slide.crop.h * source.heightPx)
    : source.widthPx / source.heightPx;
}

/** `px` rounded to a multiple of `stepPx` and clamped to 1080…2160; invalid → 1080 (prd 3.17.1). */
function clampedWidthPx(px: number, stepPx: number): number {
  const rounded = Number.isFinite(px) ? Math.round(px / stepPx) * stepPx : EXPORT_MIN_WIDTH_PX;
  return Math.min(EXPORT_MAX_WIDTH_PX, Math.max(EXPORT_MIN_WIDTH_PX, rounded));
}

/** `widthPx` × `widthPx / aspect`, scaled down (aspect kept) so the long side is ≤ `maxLongPx`. */
function sizeWithAspect(widthPx: number, aspect: number, maxLongPx: number): OutputSize {
  const heightPx = widthPx / aspect;
  if (Math.max(widthPx, heightPx) <= maxLongPx) {
    return { widthPx, heightPx: Math.max(1, Math.round(heightPx)) };
  }
  // The long side is exactly the cap; the short side is derived from it (minimal aspect error).
  return aspect >= 1
    ? { widthPx: maxLongPx, heightPx: Math.max(1, Math.round(maxLongPx / aspect)) }
    : { widthPx: Math.max(1, Math.round(maxLongPx * aspect)), heightPx: maxLongPx };
}

/**
 * Export size (px) of `slide` in `format` from its oriented source size (prd 3.17.1, prd 3.22.3):
 * `W = clamp(round_step(w_src), 1080, 2160)`, where `w_src` is the source pixels across the slide
 * width — `crop` → `crop.w × source width`, `fit` → source width; below 1080 the slide is upscaled,
 * above 2160 downscaled.
 * - Fixed formats: `H = W / aspect`; W is a multiple of the format's step
 *   ({@link EXPORT_WIDTH_STEPS_PX}: 4:5 → 4, 3:4 → 12, 1:1 → 4) so H is an integer.
 * - `original`: W a multiple of 4, `H = round(W / a)` with `a` the pixel aspect of the crop window
 *   (= the oriented source aspect for the full-frame slide of prd 3.22.3); if the long side exceeds
 *   4096 both are scaled down so it is 4096 (very tall originals).
 * A non-finite or non-positive source size gives the minimum width (and the 4:5 fallback aspect
 * for `original`).
 */
export function exportSizeFor(
  slide: Pick<Slide, 'mode' | 'crop'>,
  source: OutputSize,
  format: SlideFormat,
): OutputSize {
  const srcPx = slide.mode === 'crop' ? slide.crop.w * source.widthPx : source.widthPx;
  if (format !== 'original') {
    const widthPx = clampedWidthPx(srcPx, EXPORT_WIDTH_STEPS_PX[format]);
    const aspect = formatAspect(format) ?? FALLBACK_ASPECT;
    return { widthPx, heightPx: Math.round(widthPx / aspect) }; // integral by the step
  }
  const own = slideSourceAspect(slide, source);
  const valid = Number.isFinite(own) && own > 0;
  const widthPx = clampedWidthPx(valid ? srcPx : Number.NaN, EXPORT_WIDTH_STEP_PX);
  return sizeWithAspect(widthPx, valid ? own : FALLBACK_ASPECT, EXPORT_MAX_LONG_SIDE_PX);
}

/**
 * Preview size (px) of `slide` in `format` (prd 3.22.3): width 360 with the slide aspect — the
 * format aspect (4:5 → 360×450, 3:4 → 360×480, 1:1 → 360×360), or for `original` the pixel aspect
 * of the crop window (the oriented source aspect), with the long side capped at
 * {@link PREVIEW_MAX_LONG_SIDE_PX} (aspect kept). An invalid source size falls back to 4:5.
 */
export function previewSizeFor(
  slide: Pick<Slide, 'mode' | 'crop'>,
  source: OutputSize,
  format: SlideFormat,
): OutputSize {
  const own = slideSourceAspect(slide, source);
  const aspect = formatAspect(format) ?? (Number.isFinite(own) && own > 0 ? own : FALLBACK_ASPECT);
  return sizeWithAspect(PREVIEW_WIDTH_PX, aspect, PREVIEW_MAX_LONG_SIDE_PX);
}

/** Dev-only: a crop window whose pixel aspect differs from the output aspect gets stretched. */
function warnOnStretchedCrop(request: RenderSlideRequest): void {
  const env = (import.meta as { readonly env?: { readonly DEV?: boolean } }).env;
  if (env?.DEV !== true || request.slide.mode !== 'crop') return;
  const { slide, bitmap, size } = request;
  const cropAspect = (slide.crop.w * bitmap.width) / (slide.crop.h * bitmap.height);
  const outputAspect = size.widthPx / size.heightPx;
  if (Math.abs(cropAspect / outputAspect - 1) > CROP_ASPECT_TOLERANCE) {
    console.warn('render-web: crop window aspect differs from the output aspect', {
      itemId: slide.itemId,
      cropAspect,
      outputAspect,
    });
  }
}

function cancelled(): AppError {
  return new AppError('E_CANCELLED', 'Slide render cancelled');
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw cancelled();
}

function checkSize(size: OutputSize): void {
  const ok = (v: number): boolean => Number.isInteger(v) && v >= 1 && v <= MAX_OUTPUT_SIDE_PX;
  if (!ok(size.widthPx) || !ok(size.heightPx)) {
    throw new AppError('E_INTERNAL', 'Invalid slide output size', {
      details: { widthPx: size.widthPx, heightPx: size.heightPx },
    });
  }
}

/**
 * Renders carousel slides with WebGL2 on an OffscreenCanvas (prd 3.8). The same instance and code
 * path serve the preview (small size) and the export (W 1080…2160, prd 3.17.1 / 3.22.3); only
 * `size` differs.
 * Works on the main thread or in a worker (see `renderer.worker.ts`). Calls are serialized.
 *
 * LUTs are loaded lazily through `loadLut` (only the chosen look; none for `natural`), parsed once
 * and kept as GPU textures. A lost WebGL context is recovered once per render by recreating the
 * canvas and the context. A queued request whose signal is aborted before its turn is skipped
 * (rejected with `E_CANCELLED`, bitmap closed).
 *
 * There is no backpressure: every queued request holds its source bitmap until it runs, so callers
 * must bound the number of in-flight renders (e.g. a few per export batch / visible previews).
 */
export class SlideRenderer {
  private readonly loadLut: LutLoader;
  private readonly createCanvas: CanvasFactory;
  private readonly luts = new Map<LutId, Promise<CubeLut>>();
  private gl: GlSlideRenderer | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(options: SlideRendererOptions) {
    this.loadLut = options.loadLut;
    this.createCanvas = options.createCanvas ?? defaultCanvas;
  }

  /**
   * Renders a slide to an `ImageBitmap` (preview). The caller owns and must close the result.
   *
   * @throws AppError `E_CANCELLED` (signal), `E_OUT_OF_MEMORY`, `E_UNSUPPORTED_BROWSER` (no
   *   WebGL2), `E_INTERNAL` (bad size, LUT load/parse failure, context lost twice, GL failure)
   */
  renderToBitmap(request: RenderSlideRequest): Promise<ImageBitmap> {
    return this.run(request, (canvas) => Promise.resolve(canvas.transferToImageBitmap()));
  }

  /**
   * Renders a slide to a JPEG `Blob` (q 0.95, sRGB, no metadata — canvas encoders write none;
   * prd 3.17.1). Errors as {@link renderToBitmap}.
   */
  renderToJpeg(request: RenderSlideRequest): Promise<Blob> {
    return this.run(request, (canvas) =>
      canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY }),
    );
  }

  /**
   * Renders the whole photo with `color` and the look at `size` to an `ImageBitmap` (slide viewer,
   * prd 3.20.7): the same shader path as slides, as a full-frame `crop`. The caller owns and must
   * close the result. Errors as {@link renderToBitmap}.
   */
  renderAdjusted(request: RenderAdjustedRequest): Promise<ImageBitmap> {
    return this.renderToBitmap(adjustedSlideRequest(request));
  }

  /** Releases the GL context and the LUT cache. Pending renders still settle. Idempotent. */
  dispose(): void {
    this.disposed = true;
    this.gl?.dispose();
    this.gl = null;
    this.luts.clear();
  }

  private run<T>(
    request: RenderSlideRequest,
    read: (canvas: OffscreenCanvas) => Promise<T>,
  ): Promise<T> {
    const task = this.queue.then(() => this.renderOnce(request, read));
    this.queue = task.catch(() => undefined);
    return task.finally(() => request.bitmap.close());
  }

  private async renderOnce<T>(
    request: RenderSlideRequest,
    read: (canvas: OffscreenCanvas) => Promise<T>,
  ): Promise<T> {
    try {
      if (this.disposed) throw new AppError('E_INTERNAL', 'SlideRenderer is disposed');
      throwIfAborted(request.signal);
      checkSize(request.size);
      const preset = lookPreset(request.look);
      const lut = preset.lutId === null ? null : await this.lut(preset.lutId);
      throwIfAborted(request.signal);
      warnOnStretchedCrop(request);
      const canvas = await this.drawWithRetry(request, lut, preset.intensity);
      throwIfAborted(request.signal);
      return await read(canvas); // same task as the draw: the drawing buffer is still intact
    } catch (error) {
      throw toAppError(error, 'Slide render failed');
    }
  }

  private async drawWithRetry(
    request: RenderSlideRequest,
    lut: CubeLut | null,
    lutIntensity: number,
  ): Promise<OffscreenCanvas> {
    const { slide, size } = request;
    for (let attempt = 0; ; attempt++) {
      try {
        const gl = this.context();
        const source = await fitToTextureLimit(request.bitmap, gl.maxTextureSizePx);
        try {
          gl.render({
            source,
            mode: slide.mode,
            crop: slide.crop,
            color: slide.color,
            lut,
            lutIntensity,
            widthPx: size.widthPx,
            heightPx: size.heightPx,
          });
        } finally {
          if (source !== request.bitmap) source.close();
        }
        return gl.canvas;
      } catch (error) {
        if (!isContextLostError(error) || attempt >= 1) throw error;
        this.gl?.dispose(); // recover once on a fresh canvas/context
        this.gl = null;
      }
    }
  }

  private context(): GlSlideRenderer {
    if (this.gl?.isContextLost === true) {
      this.gl.dispose();
      this.gl = null;
    }
    this.gl ??= GlSlideRenderer.create(this.createCanvas());
    return this.gl;
  }

  private lut(id: LutId): Promise<CubeLut> {
    let pending = this.luts.get(id);
    if (pending === undefined) {
      pending = this.loadLut(id).then((text) => parseCube(text));
      this.luts.set(id, pending);
      pending.catch(() => this.luts.delete(id)); // retry on the next render
    }
    return pending;
  }
}

/** Downscales sources larger than the GPU texture limit (rare: > 16 k px panoramas). */
async function fitToTextureLimit(bitmap: ImageBitmap, limitPx: number): Promise<ImageBitmap> {
  const longSide = Math.max(bitmap.width, bitmap.height);
  if (longSide <= limitPx) return bitmap;
  const scale = limitPx / longSide;
  return createImageBitmap(bitmap, {
    resizeWidth: Math.max(1, Math.floor(bitmap.width * scale)),
    resizeHeight: Math.max(1, Math.floor(bitmap.height * scale)),
    resizeQuality: 'high',
  });
}
