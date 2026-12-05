/** Package identifier. */
export const PACKAGE_NAME = '@trip-pack/media-web';

export { cancelledError, HEVC_DECODER_SLOTS, Semaphore } from './async';
export * from './capabilities';
export * from './decodeConstants';
export { ensureExifrPatched, isExifrPatched } from './exifr';
export * from './fileKind';
export {
  type CreateBitmap,
  createHeicDecoder,
  type HeicCallOptions,
  type HeicDecoded,
  type HeicDecoder,
  type HeicDecoderOptions,
  type HeicPath,
  probeHeicWebCodecs,
} from './heic';
export { type HeifSize, readHeifSize } from './heifSize';
export type { VideoDecoderClass } from './hevcDecode';
export * from './imageDecode';
export * from './imageSize';
export * from './ingest';
export * from './partialHash';
export * from './photoMeta';
export * from './pick';
export * from './videoMeta';
export * from './videoPoster';
