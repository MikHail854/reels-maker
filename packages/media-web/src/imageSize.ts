/**
 * Photo container sniffing and pixel size from headers only (prd 2.2 `width`/`height`), without
 * decoding: JPEG `SOFn`, PNG `IHDR`, WebP `VP8 `/`VP8L`/`VP8X`, HEIF `ispe`+`irot`.
 * Reads small `Blob.slice` ranges (prd 3.13).
 */
import { AppError, type PhotoFormat } from '@trip-pack/core';

import { BoundedCursor, malformed, readBytes } from './bytes';
import { type HeifMeta, readHeifMeta } from './heifMeta';
import { readHeifSize } from './heifSize';

/** Bytes read to sniff the container (covers long iPhone `ftyp` boxes with ~10 brands). */
const SNIFF_BYTES = 128;
/** `ftyp` brands of HEIF still images (ISO/IEC 23008-12) accepted as `heic` (prd 3.1.2). */
const HEIF_BRANDS: ReadonlySet<string> = new Set([
  'heic',
  'heix',
  'hevc',
  'heim',
  'heis',
  'mif1',
  'msf1',
]);
/** AVIF brands: AVIF also lists `mif1`, but it is not an accepted format (prd 3.1.2). */
const AVIF_BRANDS: ReadonlySet<string> = new Set(['avif', 'avis']);
/** Max JPEG segments walked before the frame header (APPn, DQT, …). */
const MAX_JPEG_SEGMENTS = 256;
/** Max garbage bytes tolerated between JPEG segments before the next 0xFF marker prefix. */
const MAX_JPEG_PADDING_BYTES = 64;

/** Offset of the next 0xFF at or after `offset`, within {@link MAX_JPEG_PADDING_BYTES}. */
function nextMarker(v: DataView, offset: number): number {
  const end = Math.min(v.byteLength, offset + MAX_JPEG_PADDING_BYTES + 1);
  for (let i = offset; i < end; i++) {
    if (v.getUint8(i) === 0xff) return i;
  }
  return malformed('jpeg marker');
}

/** Result of {@link sniffPhoto}: an accepted format, an ISO BMFF file that is not HEIF, or unknown. */
export type PhotoSniff = PhotoFormat | 'notHeif' | null;

/** Container detected from the first bytes; null when not an accepted photo container. */
export async function sniffPhotoFormat(file: Blob): Promise<PhotoFormat | null> {
  const sniff = await sniffPhoto(file);
  return sniff === 'notHeif' ? null : sniff;
}

/**
 * Like {@link sniffPhotoFormat}, but reports an ISO BMFF `ftyp` that is not a HEIF still image
 * (AVIF, MP4, …) as `'notHeif'`, so a `.heic` name cannot smuggle such a file in (prd 3.1.2).
 */
export async function sniffPhoto(file: Blob): Promise<PhotoSniff> {
  return sniffHeader(await readBytes(file, 0, SNIFF_BYTES));
}

/** Share one bounded read between container detection and dimension parsing during ingest. */
export async function readPhotoHeader(file: Blob) {
  const prefix = await readBytes(file, 0, 4096);
  return {
    sniff: sniffPrefix(prefix),
    size: (format: PhotoFormat) => sizeFromHeader(file, format, prefix),
  };
}

function sniffPrefix(prefix: DataView): PhotoSniff {
  return sniffHeader(
    new DataView(prefix.buffer, prefix.byteOffset, Math.min(prefix.byteLength, SNIFF_BYTES)),
  );
}

/** Validate the container and reuse its header for HEIC decode. */
export async function readCheckedHeifMeta(file: Blob): Promise<HeifMeta> {
  const prefix = await readBytes(file, 0, 4096);
  if (sniffPrefix(prefix) === 'notHeif') throw notHeifError();
  return readHeifMeta(file, prefix);
}

function sniffHeader(v: DataView): PhotoSniff {
  const at = (i: number): number => (i < v.byteLength ? v.getUint8(i) : -1);
  const ascii = (from: number, n: number): string => {
    let s = '';
    for (let i = from; i < from + n && i < v.byteLength; i++) s += String.fromCharCode(at(i));
    return s;
  };
  if (at(0) === 0xff && at(1) === 0xd8) return 'jpeg';
  if (at(0) === 0x89 && ascii(1, 3) === 'PNG') return 'png';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return 'webp';
  if (ascii(4, 4) === 'ftyp') return isHeifFtyp(v) ? 'heic' : 'notHeif';
  return null;
}

/** Major + compatible brands of the leading `ftyp` box (within the sniffed bytes). */
function ftypBrands(v: DataView): string[] {
  const boxEnd = Math.min(v.byteLength >= 4 ? v.getUint32(0) : 0, v.byteLength);
  const brands: string[] = [];
  for (let o = 8; o + 4 <= boxEnd; o += 4) {
    if (o === 12) continue; // minor_version, not a brand
    let s = '';
    for (let i = o; i < o + 4; i++) s += String.fromCharCode(v.getUint8(i));
    brands.push(s);
  }
  return brands;
}

/** True for a HEIF still image `ftyp`; false for AVIF and for video (`isom`, `qt  `, …). */
function isHeifFtyp(v: DataView): boolean {
  const brands = ftypBrands(v);
  if (brands.some((b) => AVIF_BRANDS.has(b))) return false;
  return brands.some((b) => HEIF_BRANDS.has(b));
}

/** Stored pixel size (before EXIF orientation). */
export type PixelSize = { readonly widthPx: number; readonly heightPx: number };

function isSofMarker(marker: number): boolean {
  // SOF0..SOF15 except DHT (C4), JPG (C8) and DAC (CC).
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

async function jpegSize(file: Blob, prefix: DataView): Promise<PixelSize> {
  let offset = 2; // after SOI
  let start = 0;
  let v = prefix;
  for (let i = 0; i < MAX_JPEG_SEGMENTS; i++) {
    // Keep padding and the nine-byte frame header together. Skip large APP payloads.
    if (
      offset + MAX_JPEG_PADDING_BYTES + 9 > start + v.byteLength &&
      start + v.byteLength < file.size
    ) {
      start = offset;
      v = await readBytes(file, start, 4096);
    }
    offset = start + nextMarker(v, offset - start);
    const c = new BoundedCursor(v, offset - start, v.byteLength);
    c.skip(1); // 0xFF
    const marker = c.u8();
    if (marker === 0xff) {
      offset += 1; // fill byte
      continue;
    }
    if (marker === 0x00) {
      offset += 2; // stuffed byte, not a marker: decoders skip it too, so no size can hide behind it
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2; // standalone markers carry no length
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS before a frame header
    const length = c.u16();
    if (length < 2) malformed('jpeg segment length');
    if (isSofMarker(marker)) {
      c.skip(1); // sample precision
      const heightPx = c.u16();
      const widthPx = c.u16();
      if (widthPx === 0 || heightPx === 0) malformed('jpeg zero size');
      return { widthPx, heightPx };
    }
    offset += 2 + length;
  }
  return malformed('jpeg frame header not found');
}

function pngSize(v: DataView): PixelSize {
  const c = new BoundedCursor(v, 0, v.byteLength);
  c.skip(12);
  if (c.fourcc() !== 'IHDR') malformed('png IHDR');
  const widthPx = c.u32();
  const heightPx = c.u32();
  if (widthPx === 0 || heightPx === 0) malformed('png zero size');
  return { widthPx, heightPx };
}

function webpSize(v: DataView): PixelSize {
  const c = new BoundedCursor(v, 0, v.byteLength);
  c.skip(12);
  const chunk = c.fourcc();
  c.skip(4); // chunk size
  const le16 = (o: number): number => v.getUint16(o, true);
  const le24 = (o: number): number =>
    v.getUint8(o) | (v.getUint8(o + 1) << 8) | (v.getUint8(o + 2) << 16);
  if (chunk === 'VP8X' && v.byteLength >= 30) {
    return { widthPx: le24(24) + 1, heightPx: le24(27) + 1 };
  }
  if (chunk === 'VP8L' && v.byteLength >= 25) {
    if (v.getUint8(20) !== 0x2f) malformed('webp VP8L signature');
    const bits = v.getUint32(21, true);
    return { widthPx: (bits & 0x3fff) + 1, heightPx: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8 ' && v.byteLength >= 30) {
    if (v.getUint8(23) !== 0x9d || v.getUint8(24) !== 0x01 || v.getUint8(25) !== 0x2a) {
      malformed('webp VP8 start code');
    }
    return { widthPx: le16(26) & 0x3fff, heightPx: le16(28) & 0x3fff };
  }
  return malformed('webp chunk');
}

/**
 * Stored pixel size of a photo. For HEIF the size is already after `irot` (see `heifSize.ts`);
 * for JPEG/PNG/WebP the caller applies the EXIF orientation.
 *
 * @throws AppError `E_DECODE_FAILED` when the header is malformed
 */
export async function readPhotoSize(file: Blob, format: PhotoFormat): Promise<PixelSize> {
  const length = format === 'png' ? 24 : format === 'webp' ? 30 : 4096;
  return sizeFromHeader(file, format, await readBytes(file, 0, length));
}

async function sizeFromHeader(
  file: Blob,
  format: PhotoFormat,
  prefix: DataView,
): Promise<PixelSize> {
  switch (format) {
    case 'jpeg':
      return jpegSize(file, prefix);
    case 'png':
      return pngSize(prefix);
    case 'webp':
      return webpSize(prefix);
    case 'heic':
      return readHeifSize(file, prefix);
  }
}

/** Width/height after EXIF orientation: values 5–8 swap the axes (prd 2.2). */
export function orientedSize(size: PixelSize, orientation: number): PixelSize {
  return orientation >= 5 && orientation <= 8
    ? { widthPx: size.heightPx, heightPx: size.widthPx }
    : size;
}

/**
 * Rejects a file named/typed as HEIC whose `ftyp` is ISO BMFF but not HEIF (e.g. AVIF).
 *
 * @throws AppError `E_DECODE_FAILED` ('Not a HEIF image')
 */
export async function assertNotForeignIsoBmff(file: Blob): Promise<void> {
  if ((await sniffPhoto(file)) === 'notHeif') throw notHeifError();
}

/** `E_DECODE_FAILED` for a file without a known photo signature (a script or document renamed). */
export function notPhotoError(): AppError {
  return new AppError('E_DECODE_FAILED', 'Not a photo', {
    details: { reason: 'unknown signature' },
  });
}

/** `E_DECODE_FAILED` for an ISO BMFF file that is not a HEIF still image. */
export function notHeifError(): AppError {
  return new AppError('E_DECODE_FAILED', 'Not a HEIF image', { details: { reason: 'not HEIF' } });
}
