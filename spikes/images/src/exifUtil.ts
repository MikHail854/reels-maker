/**
 * exifr wrapper. Every module of the spike imports exifr through this file so the HEIC fix below
 * is applied before the first parse.
 *
 * Root cause (real trip set, 2026-12-04): exifr 7.1.3 `HeifFileParser.canHandle` rejects files whose
 * `ftyp` box is longer than 50 bytes (`if (ftypLength > 50) return false`). Recent iPhones write a
 * 52-byte `ftyp` (major `heic`, 9 compatible brands incl. `MiHB,MiHA,heix,MiHE,MiPr,tmap`), so
 * exifr threw "Unknown file format" for 93% of the HEICs. The fix replaces the registered `heic`
 * parser by a subclass with a size-safe brand check; parsing itself is unchanged.
 */
import {
  fileParsers,
  orientation as exifrOrientation,
  parse as exifrParse,
  thumbnail as exifrThumbnail,
} from 'exifr';

/** Subset of exifr's internal BufferView used by `canHandle`. */
type ExifrView = {
  byteLength: number;
  getUint16(o: number): number;
  getString(o: number, n: number): string;
};
type HeifParserClass = (new (...args: never[]) => object) & { type: string; patchedFtyp?: true };

/** Upper bound for the `ftyp` box we inspect (exifr's first chunk is far larger). */
const MAX_FTYP_BYTES = 1024;

function patchHeifParser(): void {
  const Base = fileParsers.get('heic') as HeifParserClass | undefined;
  if (!Base || Base.patchedFtyp) return;
  const brand = Base.type;
  class LongFtypHeifParser extends Base {
    static override patchedFtyp = true as const;
    static canHandle(file: ExifrView, firstTwoBytes: number): boolean {
      if (firstTwoBytes !== 0) return false; // ftyp size < 65536
      if (file.getString(4, 4) !== 'ftyp') return false;
      const ftypEnd = Math.min(file.getUint16(2), file.byteLength, MAX_FTYP_BYTES);
      const brands: string[] = [];
      for (let o = 8; o + 4 <= ftypEnd; o += 4) brands.push(file.getString(o, 4)); // major + compatible
      return brands.includes(brand);
    }
  }
  Object.defineProperty(LongFtypHeifParser, 'type', { value: Base.type });
  fileParsers.set('heic', LongFtypHeifParser);
}

patchHeifParser();

export { exifrOrientation, exifrParse, exifrThumbnail };

/** EXIF orientation (1..8), 1 when absent or unreadable. */
export async function exifrOrientationSafe(file: Blob): Promise<number> {
  const o = await exifrOrientation(file).catch(() => undefined);
  return typeof o === 'number' ? o : 1;
}

/**
 * Tags to pick for time/GPS/device. `latitude`/`longitude` are computed by exifr from the raw GPS
 * tags, so the raw tags must be picked too — picking only `latitude` yields no GPS at all.
 */
export const EXIF_META_PICK = [
  'DateTimeOriginal',
  'OffsetTimeOriginal',
  'Make',
  'Model',
  'Orientation',
  'GPSLatitude',
  'GPSLongitude',
  'GPSLatitudeRef',
  'GPSLongitudeRef',
  'latitude',
  'longitude',
];
