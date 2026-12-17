/**
 * Carousel JPEGs (prd 3.12.1, prd 3.17.1, prd 3.22.3): every slide gets its output size from its
 * source and the plan's slide format (W 1080…2160, H by the format aspect or, for `original`, the
 * photo's own aspect; render-web `exportSizeFor`), is decoded at the size that output needs,
 * rendered by the render-web renderer (the preview path) and encoded as JPEG q 0.95 without metadata.
 */
import {
  AppError,
  type ChapterStartWall,
  type Look,
  type PlanOverrides,
  type Slide,
  type SlideFormat,
  type TitleTarget,
  type TripPlan,
  fullTitle,
  publicationOrder,
  reviewGroups,
} from '@trip-pack/core';
import { type RendererWorkerClient, exportSizeFor } from '@trip-pack/render-web';

import { EXPORT_RENDER_CONCURRENCY, SLIDE_ESTIMATE_BYTES } from './constants';
import type { ExportEntry } from './entries';
import { cancelledError, throwIfAborted, toExportError } from './errors';
import { carouselFolderName, slideFileName } from './naming';
import { type DecodeSource, type ExportSources, decodeSizePx } from './sources';

/** The slice of the renderer client export uses (render-web `RendererWorkerClient`). */
export type SlideJpegRenderer = Pick<RendererWorkerClient, 'renderToJpeg'>;

/** One carousel to save (prd 3.22.7.3). */
type OutputSlide = Slide | { itemId: string; encodeClip: (signal: AbortSignal) => Promise<Blob> };

export type CarouselJob = {
  /** Overrides key: chapter id or `summary`. */
  readonly key: string;
  /** Publication number, zero-padded (`00` summary, `01`…; core `publicationOrder`). */
  readonly number: string;
  /** Full title (core `fullTitle`: chapter title or its override; summary «Итоги поездки»). */
  readonly title: string;
  /** Folder name `<NN title>` (sanitized). */
  readonly folder: string;
  readonly slides: ReadonlyArray<OutputSlide>;
  /** Slide format the slides were framed for (`TripPlan.format`, prd 3.22.3). */
  readonly format: SlideFormat;
};

function titleTarget(
  plan: TripPlan,
  key: string,
  chapterId: string | null,
  dayIndexOf: ReadonlyMap<string, number>,
): TitleTarget | null {
  if (chapterId === null) return { kind: 'summary' };
  const chapter = plan.chapters.find((c) => c.id === chapterId);
  if (chapter === undefined) return null;
  return { kind: 'chapter', chapter, dayIndex: dayIndexOf.get(key) ?? 1 };
}

function slidesOf(plan: TripPlan, chapterId: string | null): ReadonlyArray<Slide> {
  if (chapterId === null) return plan.summary?.carousel.slides ?? [];
  return plan.chapters.find((c) => c.id === chapterId)?.carousel?.slides ?? [];
}

/**
 * Carousels to save, in publication order (prd 3.22.6.6, prd 3.22.7.3): core `publicationOrder`
 * of the effective `plan` (overrides already applied) with `overrides` (`carouselOrder`,
 * `excludedFromExport`, `title`); carousels excluded from saving (`number === null`) are skipped.
 * Folder `<NN title>` = the publication number and `fullTitle`.
 *
 * @param startWall local wall time of each chapter's `dateFrom` (core `chapterStartWallResolver`)
 */
export function listCarousels(
  plan: TripPlan,
  overrides: PlanOverrides,
  startWall: ChapterStartWall,
): CarouselJob[] {
  const dayIndexOf = new Map(
    reviewGroups(plan, overrides, startWall).groups.flatMap((g) =>
      g.carouselKeys.map((key) => [key, g.dayIndex] as const),
    ),
  );
  const jobs: CarouselJob[] = [];
  for (const entry of publicationOrder(plan, overrides, startWall)) {
    const target = titleTarget(plan, entry.key, entry.chapterId, dayIndexOf);
    const local = plan.trips?.find((t) => t.key === entry.key)?.summary;
    const slides = local?.carousel.slides ?? slidesOf(plan, entry.chapterId);
    if (entry.number === null || target === null || slides.length === 0) continue;
    const title =
      local?.title ??
      (plan.trips && entry.chapterId === null ? plan.summary?.title : undefined) ??
      fullTitle(target, overrides.carousels[entry.key]);
    jobs.push({
      key: entry.key,
      number: entry.number,
      title,
      folder: carouselFolderName(entry.number, title),
      slides,
      format: plan.format,
    });
  }
  return jobs;
}

/** Number of slide files of `jobs` (progress total). */
export function countSlides(jobs: ReadonlyArray<CarouselJob>): number {
  return jobs.reduce((sum, job) => sum + job.slides.length, 0);
}

/** Estimated bytes of `slideCount` saved slides: `s × 1.5 MiB` (prd 3.22.7.2). */
export function estimateSlidesBytes(slideCount: number): number {
  return slideCount * SLIDE_ESTIMATE_BYTES;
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
  readonly slide: OutputSlide;
  readonly format: SlideFormat;
  readonly path: ReadonlyArray<string>;
};

function slideTasks(jobs: ReadonlyArray<CarouselJob>): SlideTask[] {
  return jobs.flatMap((job) =>
    job.slides.map((slide, i) => ({
      slide,
      format: job.format,
      path: [
        job.folder,
        slideFileName(i, job.slides.length).replace(
          /\.jpg$/,
          'encodeClip' in slide ? '.mp4' : '.jpg',
        ),
      ],
    })),
  );
}

async function renderSlide(task: SlideTask, options: RenderCarouselsOptions): Promise<ExportEntry> {
  const { slide, format, path } = task;
  const { signal } = options;
  const details = { itemId: slide.itemId, path: path.join('/') };
  throwIfAborted(signal);
  if ('encodeClip' in slide) {
    try {
      const data = await slide.encodeClip(signal);
      throwIfAborted(signal);
      return { path, data };
    } catch (error) {
      throw toExportError(error, signal, details);
    }
  }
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
 * Renders the slides of `jobs` to JPEG entries `<NN title>/NN.jpg` (prd 3.22.7.3; sizes prd 3.17.1,
 * prd 3.22.3), in order, with bounded concurrency (the renderer client has no backpressure).
 *
 * @throws AppError `E_CANCELLED` (signal), `E_EXPORT_FAILED` (decode failure, lost WebGL context),
 *   `E_OUT_OF_MEMORY`, `E_INTERNAL` (source missing, unexpected renderer failure)
 */
export function renderCarousels(
  jobs: ReadonlyArray<CarouselJob>,
  options: RenderCarouselsOptions,
): AsyncGenerator<ExportEntry> {
  const limit = Math.max(1, Math.floor(options.concurrency ?? EXPORT_RENDER_CONCURRENCY));
  const tasks = slideTasks(jobs);
  const mixed = tasks.some(({ slide }) => 'encodeClip' in slide);
  return mapOrdered(tasks, mixed ? 1 : limit, (task) => renderSlide(task, options));
}
