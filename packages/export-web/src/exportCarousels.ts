/**
 * Carousel JPEGs (prd 3.12.1, prd 3.17.1, prd 3.22.3): every slide gets its output size from its
 * source and the plan's slide format (W 1080…2160, H by the format aspect or, for `original`, the
 * photo's own aspect; render-web `exportSizeFor`), is decoded at the size that output needs,
 * rendered by the render-web renderer (the preview path) and encoded as JPEG q 0.95 without metadata.
 */
import {
  AppError,
  type Look,
  SUMMARY_KEY,
  type Slide,
  type SlideFormat,
  type TripPlan,
} from '@trip-pack/core';
import { type RendererWorkerClient, exportSizeFor } from '@trip-pack/render-web';

import { CAROUSELS_FOLDER, EXPORT_RENDER_CONCURRENCY } from './constants';
import type { ExportEntry } from './entries';
import { cancelledError, throwIfAborted, toExportError } from './errors';
import { chapterFolderName, numberWidth, slideFileName, summaryFolderName } from './naming';
import { type DecodeSource, type ExportSources, decodeSizePx } from './sources';

/** The slice of the renderer client export uses (render-web `RendererWorkerClient`). */
export type SlideJpegRenderer = Pick<RendererWorkerClient, 'renderToJpeg'>;

/** One carousel to export: its overrides key (chapter id or `summary`) and folder. */
export type CarouselJob = {
  readonly key: string;
  readonly folder: string;
  readonly slides: ReadonlyArray<Slide>;
  /** Slide format the slides were framed for (`TripPlan.format`, prd 3.22.3). */
  readonly format: SlideFormat;
};

/**
 * Carousels to export, in output order: the summary (`00_Итоги поездки`) first, then every chapter
 * with a carousel as `NN_<title>`, where NN is the chapter's 1-based position in the plan — the same
 * number as its `originals/` folder (prd 2.4). Keys in `skip` (chapter ids or `summary`; the
 * `excludedFromExport` overrides) are left out.
 */
export function listCarousels(
  plan: TripPlan,
  skip: ReadonlySet<string> = new Set(),
): CarouselJob[] {
  const width = numberWidth(plan.chapters.length);
  const jobs: CarouselJob[] = [];
  if (plan.summary !== null && !skip.has(SUMMARY_KEY)) {
    jobs.push({
      key: SUMMARY_KEY,
      folder: summaryFolderName(width),
      slides: plan.summary.carousel.slides,
      format: plan.format,
    });
  }
  plan.chapters.forEach((chapter, i) => {
    if (chapter.carousel === null || skip.has(chapter.id)) return;
    jobs.push({
      key: chapter.id,
      folder: chapterFolderName(i + 1, chapter.title, width),
      slides: chapter.carousel.slides,
      format: plan.format,
    });
  });
  return jobs;
}

/** Number of slide files of `jobs` (progress total). */
export function countSlides(jobs: ReadonlyArray<CarouselJob>): number {
  return jobs.reduce((sum, job) => sum + job.slides.length, 0);
}

/** Dependencies of {@link renderCarousels}. */
export type RenderCarouselsOptions = {
  readonly renderer: SlideJpegRenderer;
  readonly decodeSource: DecodeSource;
  readonly sources: ExportSources;
  readonly look: Look;
  readonly signal: AbortSignal;
  /** In-flight decode+render tasks; defaults to {@link EXPORT_RENDER_CONCURRENCY}. */
  readonly concurrency?: number;
};

type SlideTask = {
  readonly slide: Slide;
  readonly format: SlideFormat;
  readonly path: ReadonlyArray<string>;
};

function slideTasks(jobs: ReadonlyArray<CarouselJob>): SlideTask[] {
  return jobs.flatMap((job) =>
    job.slides.map((slide, i) => ({
      slide,
      format: job.format,
      path: [CAROUSELS_FOLDER, job.folder, slideFileName(i, job.slides.length)],
    })),
  );
}

async function renderSlide(task: SlideTask, options: RenderCarouselsOptions): Promise<ExportEntry> {
  const { slide, format, path } = task;
  const { signal } = options;
  const details = { itemId: slide.itemId, path: path.join('/') };
  throwIfAborted(signal);
  const source = options.sources.get(slide.itemId);
  if (source?.kind !== 'photo') {
    throw new AppError('E_INTERNAL', 'Slide source missing or not a photo', { details });
  }
  const size = exportSizeFor(slide, source, format); // prd 3.17.1, prd 3.22.3
  const target = decodeSizePx(slide, source.widthPx, source.heightPx, size);
  let bitmap: ImageBitmap;
  try {
    bitmap = await options.decodeSource(slide.itemId, target, signal);
  } catch (error) {
    throw toExportError(error, signal, details);
  }
  if (signal.aborted) {
    bitmap.close();
    throw cancelledError();
  }
  try {
    // The renderer takes ownership of `bitmap` (closed when the render settles).
    const data = await options.renderer.renderToJpeg({
      slide,
      bitmap,
      look: options.look,
      size,
      signal,
    });
    return { path, data };
  } catch (error) {
    throw toExportError(error, signal, details);
  }
}

/**
 * Runs `fn` over `items` with at most `limit` calls in flight and yields the results in input
 * order. When the consumer stops (error, cancel, `return`), it waits for the in-flight calls to
 * settle before finishing, so no decode/render outlives the export.
 */
async function* mapOrdered<T, R>(
  items: ReadonlyArray<T>,
  limit: number,
  fn: (item: T) => Promise<R>,
): AsyncGenerator<R> {
  const inFlight: Promise<R>[] = [];
  let next = 0;
  try {
    for (;;) {
      while (inFlight.length < limit && next < items.length) {
        const task = fn(items[next++] as T);
        task.catch(() => undefined); // observed below; avoids unhandled rejections while queued
        inFlight.push(task);
      }
      const head = inFlight.shift();
      if (head === undefined) return;
      yield await head;
    }
  } finally {
    await Promise.allSettled(inFlight);
  }
}

/**
 * Renders the slides of `jobs` to JPEG entries `carousels/<folder>/NN.jpg` (prd 2.4, prd 3.12.1, prd 3.17.1, prd 3.22.3),
 * in order, with bounded concurrency (the renderer client has no backpressure).
 *
 * @throws AppError `E_CANCELLED` (signal), `E_EXPORT_FAILED` (decode failure, lost WebGL context),
 *   `E_OUT_OF_MEMORY`, `E_INTERNAL` (source missing, unexpected renderer failure)
 */
export function renderCarousels(
  jobs: ReadonlyArray<CarouselJob>,
  options: RenderCarouselsOptions,
): AsyncGenerator<ExportEntry> {
  const limit = Math.max(1, Math.floor(options.concurrency ?? EXPORT_RENDER_CONCURRENCY));
  return mapOrdered(slideTasks(jobs), limit, (task) => renderSlide(task, options));
}
