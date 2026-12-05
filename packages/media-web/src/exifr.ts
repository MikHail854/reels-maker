/**
 * exifr access point. Every media-web module must import exifr through this file and call
 * {@link ensureExifrPatched} before parsing, so the HEIC fix below is active.
 *
 * Root cause (Phase 0 real trip set, docs/spikes/images.md): exifr 7.1.3
 * `HeifFileParser.canHandle` rejects files whose `ftyp` box is longer than 50 bytes
 * (`if (ftypLength > 50) return false`). Recent iPhones write a 52-byte `ftyp` (major `heic`,
 * 9 compatible brands incl. `MiHB,MiHA,heix,MiHE,MiPr,tmap`), so exifr threw "Unknown file format"
 * for 93% of the HEICs. The fix replaces the registered `heic` parser by a subclass with a
 * size-safe brand check; parsing itself is unchanged. TODO: report upstream (exifr issue tracker)
 * and drop this patch once a fixed release exists.
 *
 * `fileParsers` is imported from the same `exifr` entry as `parse`, so both use one registry
 * (mixing the full build with `exifr/dist/lite.esm.mjs` would leave the patch a silent no-op).
 * The `avif` parser keeps exifr's 50-byte limit: AVIF is not an accepted format (prd 3.1.2).
 */
import { fileParsers, parse, thumbnail } from 'exifr';

/** Subset of exifr's internal BufferView used by `canHandle`. */
type ExifrView = {
  readonly byteLength: number;
  getUint16(offset: number): number;
  getString(offset: number, length: number): string;
};

type HeifParserClass = (new (...args: never[]) => object) & {
  readonly type: string;
  readonly patchedFtyp?: true;
  canHandle(file: ExifrView, firstTwoBytes: number): boolean;
};

/** Upper bound of the `ftyp` box we inspect (exifr's first chunk is far larger). */
const MAX_FTYP_BYTES = 1024;

/**
 * Replaces exifr's `heic` file parser by a subclass that accepts any `ftyp` length.
 * Idempotent; call it from every entry point that parses (ingest, worker bootstrap).
 *
 * @returns true when the patched parser is registered
 */
export function ensureExifrPatched(): boolean {
  const Base = fileParsers.get('heic') as HeifParserClass | undefined;
  if (!Base) return false;
  if (Base.patchedFtyp) return true;
  const brand = Base.type;
  class LongFtypHeifParser extends Base {
    static override readonly patchedFtyp = true as const;
    static override canHandle(file: ExifrView, firstTwoBytes: number): boolean {
      if (firstTwoBytes !== 0) return false; // ftyp size < 65536
      if (file.byteLength < 12 || file.getString(4, 4) !== 'ftyp') return false;
      const ftypEnd = Math.min(file.getUint16(2), file.byteLength, MAX_FTYP_BYTES);
      for (let o = 8; o + 4 <= ftypEnd; o += 4) {
        if (o === 12) continue; // minor_version, not a brand
        if (file.getString(o, 4) === brand) return true; // major + compatible brands
      }
      return false;
    }
  }
  Object.defineProperty(LongFtypHeifParser, 'type', { value: brand });
  fileParsers.set('heic', LongFtypHeifParser);
  return true;
}

/** True when the registered `heic` parser is the patched one (for tests/diagnostics). */
export function isExifrPatched(): boolean {
  return (fileParsers.get('heic') as HeifParserClass | undefined)?.patchedFtyp === true;
}

export { parse as exifrParse, thumbnail as exifrThumbnail };
