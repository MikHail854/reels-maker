/**
 * Tiny readers for checking an exported ZIP (client-zip, "store" method, prd 3.12) and its JPEGs
 * without extra dependencies: central-directory walk (no ZIP64 — test archives are small), JPEG
 * SOF dimensions and the list of APPn markers before the scan.
 */

/** A stored ZIP entry. */
export type ZipEntry = { readonly name: string; readonly data: Buffer };

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

function findEocd(zip: Buffer): number {
  for (let p = zip.length - 22; p >= Math.max(0, zip.length - 22 - 0xffff); p--) {
    if (zip.readUInt32LE(p) === EOCD_SIG) return p;
  }
  throw new Error('ZIP: end of central directory not found');
}

/** Entries of a stored (uncompressed) ZIP; throws on compressed entries or ZIP64. */
export function readStoredZip(zip: Buffer): ZipEntry[] {
  const eocd = findEocd(zip);
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  if (count === 0xffff || p === 0xffffffff) throw new Error('ZIP64 is not supported here');
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(p) !== CD_SIG) throw new Error(`ZIP: bad central header at ${String(p)}`);
    const method = zip.readUInt16LE(p + 10);
    const size = zip.readUInt32LE(p + 20);
    const nameLen = zip.readUInt16LE(p + 28);
    const extraLen = zip.readUInt16LE(p + 30);
    const commentLen = zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    const name = zip.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    if (method !== 0) throw new Error(`ZIP: ${name} is compressed (method ${String(method)})`);
    if (zip.readUInt32LE(local) !== LOCAL_SIG) throw new Error(`ZIP: bad local header of ${name}`);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    entries.push({ name, data: zip.subarray(start, start + size) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** JPEG facts: frame size and the APPn markers (0xE0..0xEF) present before the scan. */
export type JpegInfo = {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly appMarkers: ReadonlyArray<number>;
};

/** Parses JPEG markers up to SOS; throws when the data is not a baseline/progressive JPEG. */
export function jpegInfo(jpeg: Buffer): JpegInfo {
  if (jpeg.readUInt16BE(0) !== 0xffd8) throw new Error('not a JPEG (no SOI)');
  const appMarkers: number[] = [];
  let p = 2;
  while (p + 4 <= jpeg.length) {
    if (jpeg[p] !== 0xff) throw new Error(`JPEG: marker expected at ${String(p)}`);
    const marker = jpeg[p + 1] as number;
    const length = jpeg.readUInt16BE(p + 2);
    if (marker >= 0xe0 && marker <= 0xef) appMarkers.push(marker);
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      return {
        heightPx: jpeg.readUInt16BE(p + 5),
        widthPx: jpeg.readUInt16BE(p + 7),
        appMarkers,
      };
    }
    if (marker === 0xda) break;
    p += 2 + length;
  }
  throw new Error('JPEG: no SOF before the scan');
}
