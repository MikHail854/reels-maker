/**
 * Tiny EXIF (TIFF, little-endian) writer for SYNTHETIC test JPEGs only: IFD0 (Make, Model,
 * Orientation), Exif IFD (DateTimeOriginal, OffsetTimeOriginal, pixel dims), GPS IFD and IFD1
 * with an embedded JPEG thumbnail. Lets the thumbnail/orientation benches run without real files.
 */
type Entry = { tag: number; type: 2 | 3 | 4 | 5; count: number; data: Uint8Array };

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

function rationals(tag: number, values: ReadonlyArray<readonly [number, number]>): Entry {
  const data = new Uint8Array(8 * values.length);
  const dv = new DataView(data.buffer);
  values.forEach(([n, d], i) => {
    dv.setUint32(i * 8, n, true);
    dv.setUint32(i * 8 + 4, d, true);
  });
  return { tag, type: 5, count: values.length, data };
}

function ifdSize(entries: ReadonlyArray<Entry>): number {
  const extra = entries.reduce(
    (s, e) => s + (e.data.length > 4 ? e.data.length + (e.data.length % 2) : 0),
    0,
  );
  return 2 + entries.length * 12 + 4 + extra;
}

/** Writes an IFD at `offset` (TIFF-relative); returns nothing, patches `next` later by caller. */
function writeIfd(
  dv: DataView,
  bytes: Uint8Array,
  offset: number,
  entries: ReadonlyArray<Entry>,
  next: number,
): void {
  const sorted = [...entries].sort((a, b) => a.tag - b.tag);
  dv.setUint16(offset, sorted.length, true);
  let dataOff = offset + 2 + sorted.length * 12 + 4;
  sorted.forEach((e, i) => {
    const p = offset + 2 + i * 12;
    dv.setUint16(p, e.tag, true);
    dv.setUint16(p + 2, e.type, true);
    dv.setUint32(p + 4, e.count, true);
    if (e.data.length <= 4) {
      bytes.set(e.data, p + 8);
    } else {
      dv.setUint32(p + 8, dataOff, true);
      bytes.set(e.data, dataOff);
      dataOff += e.data.length + (e.data.length % 2);
    }
  });
  dv.setUint32(offset + 2 + sorted.length * 12, next, true);
}

export type SyntheticExif = {
  orientation: number;
  widthPx: number;
  heightPx: number;
  thumbnail: Uint8Array | null;
};

/** Builds a complete APP1 segment (marker included). */
export function buildExifApp1(opts: SyntheticExif): Uint8Array<ArrayBuffer> {
  const ifd0Base = [
    ascii(0x010f, 'SpikeCam'),
    ascii(0x0110, 'Synthetic 1'),
    short(0x0112, opts.orientation),
  ];
  const exif = [
    ascii(0x9003, '2026:07:14 18:30:00'),
    ascii(0x9011, '+02:00'),
    long(0xa002, opts.widthPx),
    long(0xa003, opts.heightPx),
  ];
  // Synthetic coordinates (not a real user location).
  const gps = [
    ascii(0x0001, 'N'),
    rationals(0x0002, [
      [10, 1],
      [0, 1],
      [0, 1],
    ]),
    ascii(0x0003, 'E'),
    rationals(0x0004, [
      [20, 1],
      [0, 1],
      [0, 1],
    ]),
  ];
  const thumb = opts.thumbnail;
  // Offsets are TIFF-relative. Pointer entries have fixed size, so compute layout with placeholders.
  const ifd0Len = ifdSize([...ifd0Base, long(0x8769, 0), long(0x8825, 0)]);
  const exifOff = 8 + ifd0Len;
  const gpsOff = exifOff + ifdSize(exif);
  const ifd1Off = gpsOff + ifdSize(gps);
  const ifd1Len = thumb ? ifdSize([short(0x0103, 6), long(0x0201, 0), long(0x0202, 0)]) : 0;
  const thumbOff = ifd1Off + ifd1Len;
  const tiffLen = thumbOff + (thumb?.length ?? 0);

  const tiff = new Uint8Array(tiffLen);
  const dv = new DataView(tiff.buffer);
  tiff.set([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]);
  writeIfd(
    dv,
    tiff,
    8,
    [...ifd0Base, long(0x8769, exifOff), long(0x8825, gpsOff)],
    thumb ? ifd1Off : 0,
  );
  writeIfd(dv, tiff, exifOff, exif, 0);
  writeIfd(dv, tiff, gpsOff, gps, 0);
  if (thumb) {
    writeIfd(
      dv,
      tiff,
      ifd1Off,
      [short(0x0103, 6), long(0x0201, thumbOff), long(0x0202, thumb.length)],
      0,
    );
    tiff.set(thumb, thumbOff);
  }

  const header = new TextEncoder().encode('Exif\0\0');
  const segLen = 2 + header.length + tiff.length;
  if (segLen > 0xffff) throw new Error('EXIF segment too large');
  const app1 = new Uint8Array(2 + segLen);
  app1.set([0xff, 0xe1, segLen >> 8, segLen & 0xff]);
  app1.set(header, 4);
  app1.set(tiff, 4 + header.length);
  return app1;
}

/** Inserts the APP1 segment right after SOI of a canvas-produced JPEG. */
export async function withExif(jpeg: Blob, app1: Uint8Array<ArrayBuffer>): Promise<Blob> {
  const head = new Uint8Array(await jpeg.slice(0, 2).arrayBuffer());
  if (head[0] !== 0xff || head[1] !== 0xd8) throw new Error('not a JPEG');
  return new Blob([jpeg.slice(0, 2), app1, jpeg.slice(2)], { type: 'image/jpeg' });
}
