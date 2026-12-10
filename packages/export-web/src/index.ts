/** Package identifier. */
export const PACKAGE_NAME = '@trip-pack/export-web';

export * from './constants';
export {
  DirectoryWriter,
  createTripFolder,
  pickExportDirectory,
  supportsDirectoryExport,
  writeDirectory,
} from './directory';
export type { EntryWrittenCallback, ExportEntries, ExportEntry, ExportProgress } from './entries';
export { type ExportFailureReason, toExportError } from './errors';
export * from './exportCarousel';
export {
  type CarouselJob,
  type RenderCarouselsOptions,
  type SlideJpegRenderer,
  countSlides,
  estimateSlidesBytes,
  listCarousels,
  renderCarousels,
} from './exportCarousels';
export * from './exportTrip';
export * from './naming';
export * from './sources';
export { type WriteZipOptions, ZIP_MIME_TYPE, writeZip } from './zip';
export { type PartRange, partEnd, planZipParts, splitZipParts, zipPartFileName } from './zipParts';
