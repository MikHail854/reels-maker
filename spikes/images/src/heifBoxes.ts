/**
 * Minimal HEIF (ISO BMFF) `meta` parser: primary item, its size (`ispe`), rotation (`irot`),
 * thumbnail items (`iref/thmb`), grid tiles (`iref/dimg` + grid descriptor), item locations
 * (`iloc`, construction methods 0/1) and HEVC decoder config (`hvcC`). Enough to (a) find the
 * tier-1 thumbnail item (prd 3.2.1) and (b) feed HEVC items to WebCodecs `VideoDecoder`.
 * Reads only the head of the file; item data is read on demand with `Blob.slice`.
 */
export type HeifItemInfo = {
  id: number;
  type: string;
  widthPx: number | null;
  heightPx: number | null;
  /** Counter-clockwise rotation from `irot` (0/90/180/270). */
  rotationDeg: number;
};
export type HeifInfo = {
  primary: HeifItemInfo | null;
  primaryRotationDeg: number;
  /** Thumbnail items of the primary image (iref `thmb` from → primary). */
  thumbnails: HeifItemInfo[];
  itemCount: number;
};

type Box = { type: string; start: number; content: number; end: number };
type Extent = { offset: number; length: number };
type ItemLocation = { method: number; extents: Extent[] };

function readBox(v: DataView, off: number, limit: number): Box | null {
  if (off + 8 > limit) return null;
  let size = v.getUint32(off);
  const type = fourcc(v, off + 4);
  let content = off + 8;
  if (size === 1) {
    if (off + 16 > limit) return null;
    size = Number(v.getBigUint64(off + 8));
    content = off + 16;
  } else if (size === 0) {
    size = limit - off;
  }
  if (size < 8) return null;
  return { type, start: off, content, end: Math.min(off + size, limit) };
}

function fourcc(v: DataView, off: number): string {
  return String.fromCharCode(
    v.getUint8(off),
    v.getUint8(off + 1),
    v.getUint8(off + 2),
    v.getUint8(off + 3),
  );
}

function children(v: DataView, from: number, to: number): Box[] {
  const out: Box[] = [];
  let off = from;
  for (let b = readBox(v, off, to); b; b = readBox(v, off, to)) {
    out.push(b);
    off = b.end;
  }
  return out;
}

/** Reads an unsigned big-endian integer of 0/4/8 bytes (iloc fields). */
function uint(v: DataView, off: number, size: number): number {
  if (size === 0) return 0;
  if (size === 4) return v.getUint32(off);
  if (size === 8) return Number(v.getBigUint64(off));
  if (size === 2) return v.getUint16(off);
  throw new Error(`iloc: unsupported field size ${String(size)}`);
}

type MetaParts = {
  primaryId: number | null;
  types: Map<number, string>;
  /** reference type (`thmb`, `dimg`, …) → from id → to ids (in order). */
  refs: Map<string, Map<number, number[]>>;
  props: Box[];
  assoc: Map<number, number[]>;
  locations: Map<number, ItemLocation>;
  idat: Box | null;
};

function parseIinf(v: DataView, box: Box, types: Map<number, string>): void {
  const version = v.getUint8(box.content);
  const first = box.content + 4 + (version === 0 ? 2 : 4);
  for (const infe of children(v, first, box.end)) {
    if (infe.type !== 'infe') continue;
    const iv = v.getUint8(infe.content);
    if (iv < 2) continue;
    const id = iv === 2 ? v.getUint16(infe.content + 4) : v.getUint32(infe.content + 4);
    const typeOff = infe.content + 4 + (iv === 2 ? 2 : 4) + 2;
    types.set(id, fourcc(v, typeOff));
  }
}

/** All reference types; iref version 0 = 16-bit ids, version 1 = 32-bit ids. */
function parseIref(v: DataView, box: Box, refs: MetaParts['refs']): void {
  const wide = v.getUint8(box.content) !== 0;
  const id = (o: number): number => (wide ? v.getUint32(o) : v.getUint16(o));
  const step = wide ? 4 : 2;
  for (const ref of children(v, box.content + 4, box.end)) {
    let off = ref.content;
    const from = id(off);
    off += step;
    const count = v.getUint16(off);
    off += 2;
    const to: number[] = [];
    for (let i = 0; i < count; i++, off += step) to.push(id(off));
    const byType = refs.get(ref.type) ?? new Map<number, number[]>();
    byType.set(from, [...(byType.get(from) ?? []), ...to]);
    refs.set(ref.type, byType);
  }
}

function parseIpma(v: DataView, box: Box, assoc: Map<number, number[]>): void {
  const version = v.getUint8(box.content);
  const flags = v.getUint32(box.content) & 0xffffff;
  let off = box.content + 4;
  const entries = v.getUint32(off);
  off += 4;
  for (let i = 0; i < entries; i++) {
    const id = version < 1 ? v.getUint16(off) : v.getUint32(off);
    off += version < 1 ? 2 : 4;
    const n = v.getUint8(off);
    off += 1;
    const idx: number[] = [];
    for (let j = 0; j < n; j++) {
      if (flags & 1) {
        idx.push(v.getUint16(off) & 0x7fff);
        off += 2;
      } else {
        idx.push(v.getUint8(off) & 0x7f);
        off += 1;
      }
    }
    assoc.set(id, idx);
  }
}

/** ISO/IEC 14496-12 §8.11.3 ItemLocationBox (versions 0, 1, 2). */
function parseIloc(v: DataView, box: Box, out: Map<number, ItemLocation>): void {
  const version = v.getUint8(box.content);
  let off = box.content + 4;
  const sizes = v.getUint16(off);
  off += 2;
  const offsetSize = (sizes >> 12) & 0xf;
  const lengthSize = (sizes >> 8) & 0xf;
  const baseOffsetSize = (sizes >> 4) & 0xf;
  const indexSize = version >= 1 ? sizes & 0xf : 0;
  const count = version < 2 ? v.getUint16(off) : v.getUint32(off);
  off += version < 2 ? 2 : 4;
  for (let i = 0; i < count; i++) {
    const id = version < 2 ? v.getUint16(off) : v.getUint32(off);
    off += version < 2 ? 2 : 4;
    let method = 0;
    if (version >= 1) {
      method = v.getUint16(off) & 0xf;
      off += 2;
    }
    off += 2; // data_reference_index
    const base = uint(v, off, baseOffsetSize);
    off += baseOffsetSize;
    const extentCount = v.getUint16(off);
    off += 2;
    const extents: Extent[] = [];
    for (let e = 0; e < extentCount; e++) {
      off += indexSize;
      const o = uint(v, off, offsetSize);
      off += offsetSize;
      const l = uint(v, off, lengthSize);
      off += lengthSize;
      extents.push({ offset: base + o, length: l });
    }
    out.set(id, { method, extents });
  }
}

function parseMeta(v: DataView, meta: Box): MetaParts {
  const parts: MetaParts = {
    primaryId: null,
    types: new Map(),
    refs: new Map(),
    props: [],
    assoc: new Map(),
    locations: new Map(),
    idat: null,
  };
  for (const b of children(v, meta.content + 4, meta.end)) {
    if (b.type === 'pitm') {
      parts.primaryId =
        v.getUint8(b.content) === 0 ? v.getUint16(b.content + 4) : v.getUint32(b.content + 4);
    } else if (b.type === 'iinf') parseIinf(v, b, parts.types);
    else if (b.type === 'iref') parseIref(v, b, parts.refs);
    else if (b.type === 'iloc') parseIloc(v, b, parts.locations);
    else if (b.type === 'idat') parts.idat = b;
    else if (b.type === 'iprp') {
      for (const p of children(v, b.content, b.end)) {
        if (p.type === 'ipco') parts.props = children(v, p.content, p.end);
        else if (p.type === 'ipma') parseIpma(v, p, parts.assoc);
      }
    }
  }
  return parts;
}

function itemProps(parts: MetaParts, id: number): Box[] {
  return (parts.assoc.get(id) ?? []).flatMap((idx) => {
    const p = parts.props[idx - 1];
    return p ? [p] : [];
  });
}

function itemInfo(v: DataView, parts: MetaParts, id: number): HeifItemInfo {
  let widthPx: number | null = null;
  let heightPx: number | null = null;
  let rotationDeg = 0;
  for (const p of itemProps(parts, id)) {
    if (p.type === 'ispe') {
      widthPx = v.getUint32(p.content + 4);
      heightPx = v.getUint32(p.content + 8);
    } else if (p.type === 'irot') rotationDeg = (v.getUint8(p.content) & 3) * 90;
  }
  return { id, type: parts.types.get(id) ?? '????', widthPx, heightPx, rotationDeg };
}

type Parsed = { v: DataView; parts: MetaParts };

async function parseHead(file: Blob, headBytes: number): Promise<Parsed | null> {
  const v = new DataView(await file.slice(0, headBytes).arrayBuffer());
  const top = children(v, 0, v.byteLength);
  if (top[0]?.type !== 'ftyp') return null;
  const meta = top.find((b) => b.type === 'meta');
  if (!meta) return null;
  return { v, parts: parseMeta(v, meta) };
}

function thumbnailsOf(v: DataView, parts: MetaParts): HeifItemInfo[] {
  const out: HeifItemInfo[] = [];
  for (const [from, to] of parts.refs.get('thmb') ?? []) {
    if (parts.primaryId !== null && to.includes(parts.primaryId))
      out.push(itemInfo(v, parts, from));
  }
  return out;
}

/** Parses the HEIF header (first `headBytes` of the file). Returns null for non-HEIF input. */
export async function parseHeif(file: Blob, headBytes = 1024 * 1024): Promise<HeifInfo | null> {
  const parsed = await parseHead(file, headBytes);
  if (!parsed) return null;
  const { v, parts } = parsed;
  const primary = parts.primaryId === null ? null : itemInfo(v, parts, parts.primaryId);
  return {
    primary,
    primaryRotationDeg: primary?.rotationDeg ?? 0,
    thumbnails: thumbnailsOf(v, parts),
    itemCount: parts.types.size,
  };
}

/** Largest thumbnail item (by long side), or null. */
export function bestThumbnail(info: HeifInfo | null): HeifItemInfo | null {
  const sized = (info?.thumbnails ?? []).filter((t) => t.widthPx && t.heightPx);
  sized.sort(
    (a, b) => Math.max(b.widthPx ?? 0, b.heightPx ?? 0) - Math.max(a.widthPx ?? 0, a.heightPx ?? 0),
  );
  return sized[0] ?? null;
}

// ---------- HEVC items for WebCodecs ----------

/** An `hvc1` coded item: the `hvcC` record (VideoDecoder `description`) + its bitstream. */
export type HevcItem = {
  id: number;
  widthPx: number;
  heightPx: number;
  hvcC: Uint8Array;
  data: Uint8Array;
};

/** Primary image as HEVC tiles: a single `hvc1` item or a `grid` of them (row-major). */
export type HevcImage = {
  /** Output size of the image before `irot` (grid output size or item `ispe`). */
  widthPx: number;
  heightPx: number;
  rotationDeg: number;
  columns: number;
  rows: number;
  tiles: HevcItem[];
};

async function itemData(file: Blob, p: Parsed, id: number): Promise<Uint8Array> {
  const loc = p.parts.locations.get(id);
  if (!loc) throw new Error('heif: item has no iloc entry');
  const chunks: Uint8Array[] = [];
  for (const e of loc.extents) {
    if (loc.method === 0) {
      chunks.push(new Uint8Array(await file.slice(e.offset, e.offset + e.length).arrayBuffer()));
    } else if (loc.method === 1 && p.parts.idat) {
      const start = p.parts.idat.content + e.offset;
      chunks.push(new Uint8Array(p.v.buffer.slice(start, start + e.length)));
    } else throw new Error(`heif: unsupported construction method ${String(loc.method)}`);
  }
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

function hvcCOf(p: Parsed, id: number): Uint8Array | null {
  const box = itemProps(p.parts, id).find((b) => b.type === 'hvcC');
  return box ? new Uint8Array(p.v.buffer.slice(box.content, box.end)) : null;
}

async function hevcItem(file: Blob, p: Parsed, id: number): Promise<HevcItem> {
  const info = itemInfo(p.v, p.parts, id);
  const hvcC = hvcCOf(p, id);
  if (info.type !== 'hvc1' || !hvcC || !info.widthPx || !info.heightPx) {
    throw new Error(`heif: item is not a decodable hvc1 item (${info.type})`);
  }
  return {
    id,
    widthPx: info.widthPx,
    heightPx: info.heightPx,
    hvcC,
    data: await itemData(file, p, id),
  };
}

/** Reads one HEVC item (e.g. the thumbnail) for WebCodecs. */
export async function readHevcItem(file: Blob, itemId: number): Promise<HevcItem> {
  const p = await parseHead(file, 1024 * 1024);
  if (!p) throw new Error('heif: not a HEIF file');
  return hevcItem(file, p, itemId);
}

/** Reads the primary image (single `hvc1` or `grid` of `hvc1` tiles) for WebCodecs. */
export async function readHevcPrimary(file: Blob): Promise<HevcImage> {
  const p = await parseHead(file, 1024 * 1024);
  const id = p?.parts.primaryId;
  if (!p || id === null || id === undefined) throw new Error('heif: no primary item');
  const info = itemInfo(p.v, p.parts, id);
  if (info.type === 'hvc1') {
    const tile = await hevcItem(file, p, id);
    return {
      widthPx: tile.widthPx,
      heightPx: tile.heightPx,
      rotationDeg: info.rotationDeg,
      columns: 1,
      rows: 1,
      tiles: [tile],
    };
  }
  if (info.type !== 'grid') throw new Error(`heif: unsupported primary item type ${info.type}`);
  const g = new DataView((await itemData(file, p, id)).buffer);
  const wide = (g.getUint8(1) & 1) === 1; // ImageGrid: version, flags, rows−1, columns−1, size
  const rows = g.getUint8(2) + 1;
  const columns = g.getUint8(3) + 1;
  const widthPx = wide ? g.getUint32(4) : g.getUint16(4);
  const heightPx = wide ? g.getUint32(8) : g.getUint16(6);
  const tileIds = p.parts.refs.get('dimg')?.get(id) ?? [];
  if (tileIds.length !== rows * columns) throw new Error('heif: grid tile count mismatch');
  const tiles: HevcItem[] = [];
  for (const t of tileIds) tiles.push(await hevcItem(file, p, t));
  return { widthPx, heightPx, rotationDeg: info.rotationDeg, columns, rows, tiles };
}

/** RFC 6381 codec string from an HEVCDecoderConfigurationRecord, e.g. `hvc1.1.6.L93.B0`. */
export function hevcCodecString(hvcC: Uint8Array): string {
  const b1 = hvcC[1] ?? 0;
  const space = ['', 'A', 'B', 'C'][(b1 >> 6) & 3] ?? '';
  const tier = (b1 >> 5) & 1 ? 'H' : 'L';
  const profile = b1 & 0x1f;
  let compat = 0;
  for (let i = 0; i < 4; i++) compat = (compat << 8) | (hvcC[2 + i] ?? 0);
  let reversed = 0;
  for (let i = 0; i < 32; i++) reversed = (reversed << 1) | ((compat >>> i) & 1);
  const constraints = [...hvcC.slice(6, 12)];
  while (constraints.length > 1 && constraints[constraints.length - 1] === 0) constraints.pop();
  const level = hvcC[12] ?? 0;
  return [
    'hvc1',
    `${space}${String(profile)}`,
    (reversed >>> 0).toString(16).toUpperCase(),
    `${tier}${String(level)}`,
    ...constraints.map((c) => c.toString(16).toUpperCase()),
  ].join('.');
}
