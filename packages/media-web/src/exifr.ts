/**
 * exifr access point: the only module of media-web that imports exifr, so every caller gets the
 * hardening below (prd 3.26.2).
 *
 * exifr 7.1.3 `HeifFileParser.parse` walks top-level boxes with `while (kind !== 'meta')` and
 * advances by the box length read from the file: a zero-length box loops forever, synchronously,
 * and freezes the tab. Its HEIC **and** AVIF parsers share that code and are chosen by content, so
 * a `.jpg` name reaches them too. Both are removed from the registry; HEIF Exif is located by our
 * bounded parser instead (`photoMeta.ts`) and only its TIFF payload is given to exifr.
 *
 * `fileParsers` is imported from the same `exifr` entry as `parse`, so both use one registry
 * (mixing the full build with `exifr/dist/lite.esm.mjs` would leave this a silent no-op).
 */
import { fileParsers, parse, thumbnail } from 'exifr';

function removeHeifParsers(): void {
  fileParsers.delete('heic');
  fileParsers.delete('avif');
}

/** exifr `parse` for JPEG, PNG and bare TIFF (EXIF payload) input; other containers reject. */
export function exifrParse(...args: Parameters<typeof parse>): ReturnType<typeof parse> {
  removeHeifParsers();
  return parse(...args);
}

/** exifr `thumbnail` (JPEG IFD1). The bytes are untrusted: check their size before decoding. */
export function exifrThumbnail(
  ...args: Parameters<typeof thumbnail>
): ReturnType<typeof thumbnail> {
  removeHeifParsers();
  return thumbnail(...args);
}
