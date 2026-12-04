/**
 * Cheap header probes: raw (un-oriented) pixel dimensions without decoding.
 * Reads only the first bytes of the file via `Blob.slice` (never the whole file).
 */
export type Dims = { widthPx: number; heightPx: number };

const PROBE_BYTES = 512 * 1024;

export async function probeDims(file: Blob, kind: string): Promise<Dims | null> {
  const head = new DataView(await file.slice(0, PROBE_BYTES).arrayBuffer());
  if (kind === 'jpeg') return jpegDims(head);
  if (kind === 'png') return pngDims(head);
  if (kind === 'webp') return webpDims(head);
  return null;
}

/** Scans JPEG markers for the first SOFn (excluding DHT/JPG/DAC). */
export function jpegDims(v: DataView): Dims | null {
  if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return null;
  let off = 2;
  while (off + 9 < v.byteLength) {
    if (v.getUint8(off) !== 0xff) return null;
    const marker = v.getUint8(off + 1);
    if (marker === 0xff) {
      off += 1;
      continue;
    }
    const len = v.getUint16(off + 2);
    const isSof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isSof) return { heightPx: v.getUint16(off + 5), widthPx: v.getUint16(off + 7) };
    if (marker === 0xda) return null;
    off += 2 + len;
  }
  return null;
}

function pngDims(v: DataView): Dims | null {
  if (v.byteLength < 24 || v.getUint32(0) !== 0x89504e47) return null;
  return { widthPx: v.getUint32(16), heightPx: v.getUint32(20) };
}

function webpDims(v: DataView): Dims | null {
  if (v.byteLength < 30 || v.getUint32(0) !== 0x52494646 || v.getUint32(8) !== 0x57454250)
    return null;
  const chunk = v.getUint32(12);
  if (chunk === 0x56503820) {
    // 'VP8 ' lossy: 14-bit width/height at offset 26.
    return { widthPx: v.getUint16(26, true) & 0x3fff, heightPx: v.getUint16(28, true) & 0x3fff };
  }
  if (chunk === 0x5650384c) {
    // 'VP8L' lossless: 14-bit fields packed after the signature byte.
    const b = v.getUint32(21, true);
    return { widthPx: (b & 0x3fff) + 1, heightPx: ((b >> 14) & 0x3fff) + 1 };
  }
  if (chunk === 0x56503858) {
    // 'VP8X' extended: 24-bit canvas width-1 / height-1.
    const w = v.getUint8(24) | (v.getUint8(25) << 8) | (v.getUint8(26) << 16);
    const h = v.getUint8(27) | (v.getUint8(28) << 8) | (v.getUint8(29) << 16);
    return { widthPx: w + 1, heightPx: h + 1 };
  }
  return null;
}

/** EXIF orientations 5..8 swap width and height. */
export function orientedDims(d: Dims, orientation: number): Dims {
  return orientation >= 5 && orientation <= 8 ? { widthPx: d.heightPx, heightPx: d.widthPx } : d;
}
