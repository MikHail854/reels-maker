/**
 * Synthetic EXIF (TIFF, little-endian) builder for self-made test files: IFD0 (Make, Model,
 * Orientation), Exif IFD (DateTimeOriginal, SubSecTimeOriginal, OffsetTimeOriginal) and GPS IFD.
 * Coordinates used by tests are made up; no real user data.
 */
type Entry = { tag: number; type: 2 | 3 | 4 | 5; count: number; data: Uint8Array<ArrayBuffer> };

function ascii(tag: number, s: string): Entry {
  const data = new TextEncoder().encode(`${s}\0`);
  return { tag, type: 2, count: data.length, data };
}

function short(tag: number, v: number): Entry {
  const data = new Uint8Array(2);
  new DataView(data.buffer).setUint16(0, v, true);
  return { tag, type: 3, count: 1, data };
}

function long(tag: number, v: number): Entry {
  const data = new Uint8Array(4);
  new DataView(data.buffer).setUint32(0, v, true);
  return { tag, type: 4, count: 1, data };
}

function dms(tag: number, degrees: number): Entry {
  const abs = Math.abs(degrees);
  const d = Math.floor(abs);
  const m = Math.floor((abs - d) * 60);
  const s = Math.round(((abs - d) * 60 - m) * 60 * 1000);
  const data = new Uint8Array(24);
  const dv = new DataView(data.buffer);
  [
    [d, 1],
    [m, 1],
    [s, 1000],
  ].forEach(([n = 0, den = 1], i) => {
    dv.setUint32(i * 8, n, true);
    dv.setUint32(i * 8 + 4, den, true);
  });
  return { tag, type: 5, count: 3, data };
}

function ifdSize(entries: ReadonlyArray<Entry>): number {
  const extra = entries.reduce(
    (s, e) => s + (e.data.length > 4 ? e.data.length + (e.data.length % 2) : 0),
    0,
  );
  return 2 + entries.length * 12 + 4 + extra;
}

function writeIfd(
  dv: DataView,
  bytes: Uint8Array,
  offset: number,
  entries: Entry[],
  next = 0,
): void {
  const sorted = [...entries].sort((a, b) => a.tag - b.tag);
  dv.setUint16(offset, sorted.length, true);
  let dataOff = offset + 2 + sorted.length * 12 + 4;
  sorted.forEach((e, i) => {
    const p = offset + 2 + i * 12;
    dv.setUint16(p, e.tag, true);
    dv.setUint16(p + 2, e.type, true);
    dv.setUint32(p + 4, e.count, true);
    if (e.data.length <= 4) bytes.set(e.data, p + 8);
    else {
      dv.setUint32(p + 8, dataOff, true);
      bytes.set(e.data, dataOff);
      dataOff += e.data.length + (e.data.length % 2);
    }
  });
  dv.setUint32(offset + 2 + sorted.length * 12, next, true);
}

/** EXIF fields of a synthetic file; omitted fields are not written. */
export type ExifSpec = {
  make?: string;
  model?: string;
  orientation?: number;
  /** `"YYYY:MM:DD HH:MM:SS"` */
  dateTimeOriginal?: string;
  subSecTimeOriginal?: string;
  /** `"+02:00"` */
  offsetTimeOriginal?: string;
  gps?: { lat: number; lon: number };
  /** JPEG bytes stored as the IFD1 thumbnail (JPEGInterchangeFormat). */
  thumbnail?: Uint8Array;
};

/** TIFF structure (starts with `II*\0`) holding the given tags. */
export function buildTiff(spec: ExifSpec): Uint8Array<ArrayBuffer> {
  const ifd0: Entry[] = [];
  if (spec.make !== undefined) ifd0.push(ascii(0x010f, spec.make));
  if (spec.model !== undefined) ifd0.push(ascii(0x0110, spec.model));
  if (spec.orientation !== undefined) ifd0.push(short(0x0112, spec.orientation));
  const exif: Entry[] = [];
  if (spec.dateTimeOriginal !== undefined) exif.push(ascii(0x9003, spec.dateTimeOriginal));
  if (spec.offsetTimeOriginal !== undefined) exif.push(ascii(0x9011, spec.offsetTimeOriginal));
  if (spec.subSecTimeOriginal !== undefined) exif.push(ascii(0x9291, spec.subSecTimeOriginal));
  const gps: Entry[] = [];
  if (spec.gps) {
    gps.push(ascii(0x0001, spec.gps.lat < 0 ? 'S' : 'N'), dms(0x0002, spec.gps.lat));
    gps.push(ascii(0x0003, spec.gps.lon < 0 ? 'W' : 'E'), dms(0x0004, spec.gps.lon));
  }
  const pointers = [long(0x8769, 0), ...(gps.length > 0 ? [long(0x8825, 0)] : [])];
  const exifOff = 8 + ifdSize([...ifd0, ...pointers]);
  const gpsOff = exifOff + ifdSize(exif);
  const ifd1Off = gpsOff + (gps.length > 0 ? ifdSize(gps) : 0);
  const thumb = spec.thumbnail;
  const ifd1 = thumb ? [long(0x0201, 0), long(0x0202, thumb.length)] : [];
  const thumbOff = ifd1Off + (thumb ? ifdSize(ifd1) : 0);
  const total = thumbOff + (thumb?.length ?? 0);
  const tiff = new Uint8Array(total);
  const dv = new DataView(tiff.buffer);
  tiff.set([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]);
  const ptrs = [long(0x8769, exifOff), ...(gps.length > 0 ? [long(0x8825, gpsOff)] : [])];
  writeIfd(dv, tiff, 8, [...ifd0, ...ptrs], thumb ? ifd1Off : 0);
  writeIfd(dv, tiff, exifOff, exif);
  if (gps.length > 0) writeIfd(dv, tiff, gpsOff, gps);
  if (thumb) {
    writeIfd(dv, tiff, ifd1Off, [long(0x0201, thumbOff), long(0x0202, thumb.length)]);
    tiff.set(thumb, thumbOff);
  }
  return tiff;
}

/** JPEG APP1 segment (marker included) with `Exif\0\0` + TIFF. */
export function buildExifApp1(spec: ExifSpec): Uint8Array<ArrayBuffer> {
  const tiff = buildTiff(spec);
  const header = new TextEncoder().encode('Exif\0\0');
  const segLen = 2 + header.length + tiff.length;
  const app1 = new Uint8Array(2 + segLen);
  app1.set([0xff, 0xe1, segLen >> 8, segLen & 0xff]);
  app1.set(header, 4);
  app1.set(tiff, 4 + header.length);
  return app1;
}
