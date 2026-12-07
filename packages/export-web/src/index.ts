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
export {
  type CarouselJob,
  type RenderCarouselsOptions,
  type SlideJpegRenderer,
  countSlides,
  listCarousels,
  renderCarousels,
} from './exportCarousels';
export { type OriginalsOptions, listOriginals } from './exportOriginals';
export * from './exportTrip';
export * from './naming';
export * from './sources';
export { type WriteZipOptions, ZIP_MIME_TYPE, writeZip } from './zip';
export {
  type PartFill,
  type PartRange,
  estimateZipParts,
  partEnd,
  splitZipParts,
  zipPartFileName,
} from './zipParts';
