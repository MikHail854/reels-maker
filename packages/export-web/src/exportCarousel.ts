/**
 * Per-carousel «Сохранить» (prd 3.22.7.1): one carousel's slides (3.17.1 sizes, current format) as
 * - JPEG `File`s `01.jpg`… for Web Share (`navigator.share({ files })`, the caller shares them);
 * - a new `<NN title>/` sub-folder of a picked directory (prd 3.12.6 rules);
 * - a stored ZIP `<NN title>.zip` with the root folder `<NN title>/`.
 */
import { SLIDE_MIME_TYPE } from './constants';
import type { ExportEntry } from './entries';
import { toExportError } from './errors';
import type { CarouselJob } from './exportCarousels';
import {
  type DirectoryExportResult,
  type RenderInputs,
  type Session,
  openSession,
  progressCounter,
  renderJobs,
  writeIntoNewFolder,
} from './session';
import { writeZip } from './zip';

/** Options of a single-carousel save. */
export type CarouselExportOptions = RenderInputs & {
  /** The carousel (`listCarousels` entry: number, title, folder, slides, format). */
  readonly job: CarouselJob;
};

/** Options of {@link exportCarouselToDirectory}. */
export type CarouselDirectoryOptions = CarouselExportOptions & {
  /** Picked target directory (`pickExportDirectory`). */
  readonly directory: FileSystemDirectoryHandle;
};

/** Result of {@link exportCarouselToZip}. */
export type CarouselZipResult = {
  readonly blob: Blob;
  /** `<NN title>.zip`. */
  readonly fileName: string;
  readonly fileCount: number;
};

/** The carousel's slides as entries `NN.jpg` (the `<NN title>` level dropped). */
async function* slideEntries(
  options: CarouselExportOptions,
  session: Session,
): AsyncGenerator<ExportEntry> {
  for await (const entry of renderJobs([options.job], options, session)) {
    yield { path: entry.path.slice(1), data: entry.data };
  }
}

/**
 * Renders one carousel into JPEG `File`s named `01.jpg`… in slide order (01 = cover), type
 * `image/jpeg`, no metadata — for `navigator.share({ files })` (prd 3.22.7.1). All slides are held
 * in memory until the caller drops the array.
 *
 * @throws AppError `E_CANCELLED` (signal; workers terminated first), `E_EXPORT_FAILED` (e.g.
 *   `decode_failed`), `E_OUT_OF_MEMORY`, `E_INTERNAL`
 */
export async function exportOneCarousel(options: CarouselExportOptions): Promise<File[]> {
  const session = openSession(options, options.signal);
  try {
    const tick = progressCounter(options.onProgress, options.job.slides.length);
    const files: File[] = [];
    for await (const entry of slideEntries(options, session)) {
      const name = entry.path.join('/');
      const type = name.endsWith('.mp4') ? 'video/mp4' : SLIDE_MIME_TYPE;
      files.push(new File([entry.data], name, { type }));
      tick();
    }
    return files;
  } catch (error) {
    throw toExportError(error, session.signal);
  } finally {
    session.release();
  }
}

/**
 * Writes one carousel into a new `<NN title>` sub-folder of `directory` (` (2)`… on collision,
 * nothing overwritten — prd 3.12.6, prd 3.22.7.1). Partially written files stay on cancel/error.
 *
 * @throws AppError `E_CANCELLED`, `E_EXPORT_FAILED` (both with `details.folderName` once the folder
 *   exists), `E_OUT_OF_MEMORY`, `E_INTERNAL`
 */
export function exportCarouselToDirectory(
  options: CarouselDirectoryOptions,
): Promise<DirectoryExportResult> {
  return writeIntoNewFolder(
    options.directory,
    options.job.folder,
    (session) => slideEntries(options, session),
    options.job.slides.length,
    options,
  );
}

/**
 * Packs one carousel into a stored ZIP `<NN title>.zip` with entries `<NN title>/NN.jpg`
 * (prd 3.22.7.1).
 *
 * @throws AppError `E_CANCELLED`, `E_EXPORT_FAILED`, `E_OUT_OF_MEMORY`, `E_INTERNAL`
 */
export async function exportCarouselToZip(
  options: CarouselExportOptions,
): Promise<CarouselZipResult> {
  const session = openSession(options, options.signal);
  try {
    const onEntryWritten = progressCounter(options.onProgress, options.job.slides.length);
    const root = options.job.folder;
    const blob = await writeZip(slideEntries(options, session), root, {
      signal: session.signal,
      onEntryWritten,
    });
    return { blob, fileName: `${root}.zip`, fileCount: options.job.slides.length };
  } catch (error) {
    throw toExportError(error, session.signal);
  } finally {
    session.release();
  }
}
