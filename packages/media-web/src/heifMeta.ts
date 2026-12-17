/**
 * Bounded HEIF (ISO/IEC 23008-12 on ISO BMFF) `meta` parser: primary item (`pitm`), item types
 * (`iinf`), references (`iref`: `thmb`, `dimg`, …), locations (`iloc` v0–2, construction methods
 * 0 = file and 1 = `idat`), and item properties in `ipma` order (`ispe`, `irot`, `imir`, `clap`,
 * `hvcC`). Used for the display size (prd 2.2), the tier-1 thumbnail item (prd 3.2.1) and the
 * WebCodecs HEVC path (prd 3.2.4).
 *
 * Safety (T2 review): the file is read only through `Blob.slice`; top-level boxes are walked by
 * their headers (so `mdat` may precede `meta`) and exactly the `meta` box is read, with a size cap.
 * Every box is parsed with its own {@link BoundedCursor} (a read past the box end throws
 * `E_DECODE_FAILED`); `largesize` < 16 or > MAX_SAFE_INTEGER is rejected; every count field
 * (`item_count`, `entry_count`, `extent_count`, …) is capped by the bytes left in its box, so
 * zero-size `iloc` fields cannot loop billions of times. Parse once per file and pass the result
 * along.
 */
import { BoundedCursor, malformed, readBytes } from './bytes';

/** Upper bound of a `meta` box we read; real iPhone `meta` boxes are a few KB. */
export const MAX_META_BYTES = 4 * 1024 * 1024;
/** Upper bound of top-level boxes walked before giving up. */
const MAX_TOP_LEVEL_BOXES = 64;
/** Upper bound of items / ipma entries / references per item (iPhone HEIC: ≈ 50–100 items). */
export const MAX_ITEMS = 10_000;
/** Upper bound of extents per item (real files use 1). */
export const MAX_EXTENTS_PER_ITEM = 256;
/** Upper bound of one item's data we read (a grid tile / thumbnail is ≤ a few hundred KB). */
export const MAX_ITEM_BYTES = 64 * 1024 * 1024;

/** Box header inside the `meta` DataView. */
export type BoxHeader = {
  readonly type: string;
  readonly contentStart: number;
  readonly end: number;
};

/** One extent of an item (absolute file offset for method 0, `idat` offset for method 1). */
export type ItemExtent = {
  readonly offset: number;
  /** 0 = up to the end of the referenced data (ISO/IEC 14496-12 §8.11.3). */
  readonly length: number;
};

/** `iloc` entry of an item. */
export type ItemLocation = {
  /** 0 = file offset, 1 = `idat`, 2 = item offset (unsupported). */
  readonly method: number;
  /** `data_reference_index` ≠ 0 means the data lives in another file (rejected on read). */
  readonly external: boolean;
  readonly extents: ReadonlyArray<ItemExtent>;
};

/** Transform/size properties of an item, in `ipma` order. */
export type HeifProperty =
  | { readonly type: 'ispe'; readonly widthPx: number; readonly heightPx: number }
  /** Counter-clockwise rotation (degrees). */
  | { readonly type: 'irot'; readonly ccwDeg: 0 | 90 | 180 | 270 }
  /**
   * Mirror. `axis` 0 = top↔bottom (mirror about the horizontal axis), 1 = left↔right — the
   * HEIF 2nd edition `mode` semantics, as implemented by libheif (`heif_transform_mirror_direction`).
   */
  | { readonly type: 'imir'; readonly axis: 0 | 1 }
  /** Clean aperture (crop), as rationals. */
  | {
      readonly type: 'clap';
      readonly widthN: number;
      readonly widthD: number;
      readonly heightN: number;
      readonly heightD: number;
      readonly horizOffN: number;
      readonly horizOffD: number;
      readonly vertOffN: number;
      readonly vertOffD: number;
    }
  | { readonly type: 'hvcC'; readonly record: Uint8Array<ArrayBuffer> }
  | { readonly type: 'other'; readonly fourcc: string };

/** An item of the `meta` box. */
export type HeifItem = {
  readonly id: number;
  /** `infe` item type (`hvc1`, `grid`, `Exif`, …); `????` when absent. */
  readonly type: string;
  readonly properties: ReadonlyArray<HeifProperty>;
  readonly location: ItemLocation | null;
};

/** Parsed `meta` box. */
export type HeifMeta = {
  readonly primaryId: number;
  readonly items: ReadonlyMap<number, HeifItem>;
  /** Reference type → from-id → to-ids (in order). */
  readonly refs: ReadonlyMap<string, ReadonlyMap<number, ReadonlyArray<number>>>;
  /** Content of the `idat` box (construction method 1), null when absent. */
  readonly idat: Uint8Array<ArrayBuffer> | null;
};

/** Parses a box header at the cursor; the box must end inside the cursor's range. */
function readChildHeader(c: BoundedCursor): BoxHeader {
  const start = c.offset;
  const size32 = c.u32();
  const type = c.fourcc();
  let size = size32;
  if (size32 === 1) {
    size = c.u64();
    if (size < 16) malformed('largesize < 16');
  } else if (size32 === 0) {
    size = c.end - start;
  }
  if (size < c.offset - start) malformed(`box ${type} too small`);
  const end = start + size;
  if (end > c.end) malformed(`box ${type} exceeds its parent`);
  return { type, contentStart: c.offset, end };
}

function* children(view: DataView, from: number, to: number): Generator<BoxHeader> {
  const c = new BoundedCursor(view, from, to);
  while (c.remaining >= 8) {
    const box = readChildHeader(c);
    yield box;
    c.skip(box.end - c.offset);
  }
}

function cursorOf(view: DataView, box: BoxHeader): BoundedCursor {
  return new BoundedCursor(view, box.contentStart, box.end);
}

/** Reads version + flags of a FullBox. */
function fullBoxHeader(c: BoundedCursor): { version: number; flags: number } {
  const version = c.u8();
  const flags = (c.u8() << 16) | (c.u8() << 8) | c.u8();
  return { version, flags };
}

/** Throws when `count` entries of at least `minBytes` each cannot fit in the cursor's box. */
function capCount(c: BoundedCursor, count: number, minBytes: number, what: string): void {
  if (count * Math.max(1, minBytes) > c.remaining) malformed(`${what} count exceeds its box`);
}

/** Throws when a count exceeds {@link MAX_ITEMS} (bounds work on hostile files, T8 review). */
function capItems(count: number, what: string): void {
  if (count > MAX_ITEMS) malformed(`too many ${what}`);
}

/** Appends `values` to the list of `key` in place (no quadratic re-spreading). */
function appendTo(
  map: Map<number, number[]>,
  key: number,
  values: ReadonlyArray<number>,
  what: string,
): void {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  capItems(list.length + values.length, what);
  for (const v of values) list.push(v);
}

/** Finds the top-level `meta` box by walking box headers with small `Blob.slice` reads. */
export async function readMetaBox(file: Blob, prefix?: DataView): Promise<DataView> {
  const first = prefix ?? (await readBytes(file, 0, 4096));
  let offset = 0;
  for (let i = 0; i < MAX_TOP_LEVEL_BOXES && offset + 8 <= file.size; i++) {
    const buffered = offset + 16 <= first.byteLength || first.byteLength === file.size;
    const head = buffered ? first : await readBytes(file, offset, 16);
    const c = new BoundedCursor(head, buffered ? offset : 0, head.byteLength);
    const size32 = c.u32();
    const type = c.fourcc();
    let size = size32 === 0 ? file.size - offset : size32;
    if (size32 === 1) {
      size = c.u64();
      if (size < 16) malformed('largesize < 16');
    } else if (size < 8) malformed(`box ${type} too small`);
    if (i === 0 && type !== 'ftyp') malformed('not an ISO BMFF file');
    if (offset + size > file.size) malformed(`box ${type} truncated`);
    if (type === 'meta') {
      if (size > MAX_META_BYTES) malformed('meta box too large');
      if (offset + size <= first.byteLength) {
        return new DataView(first.buffer, first.byteOffset + offset, size);
      }
      return readBytes(file, offset, size);
    }
    offset += size;
  }
  return malformed('no meta box');
}

function parsePitm(view: DataView, box: BoxHeader): number {
  const c = cursorOf(view, box);
  const { version } = fullBoxHeader(c);
  return version === 0 ? c.u16() : c.u32();
}

function parseIinf(view: DataView, box: BoxHeader, types: Map<number, string>): void {
  const c = cursorOf(view, box);
  const { version } = fullBoxHeader(c);
  const count = version === 0 ? c.u16() : c.u32();
  capItems(count, 'iinf entries');
  capCount(c, count, 12, 'iinf entry');
  for (const infe of children(view, c.offset, box.end)) {
    if (infe.type !== 'infe') continue;
    const ic = cursorOf(view, infe);
    const { version: iv } = fullBoxHeader(ic);
    if (iv < 2) continue; // v0/v1 have no item_type
    const id = iv === 2 ? ic.u16() : ic.u32();
    ic.skip(2); // item_protection_index
    types.set(id, ic.fourcc());
  }
}

type MutableRefs = Map<string, Map<number, number[]>>;

/** All reference types; iref version 0 = 16-bit ids, version 1 = 32-bit ids. */
function parseIref(view: DataView, box: BoxHeader, refs: MutableRefs): void {
  const c = cursorOf(view, box);
  const { version } = fullBoxHeader(c);
  const idSize = version === 0 ? 2 : 4;
  for (const ref of children(view, c.offset, box.end)) {
    const rc = cursorOf(view, ref);
    const from = rc.uint(idSize);
    const count = rc.u16();
    capCount(rc, count, idSize, 'iref');
    const to: number[] = [];
    for (let i = 0; i < count; i++) to.push(rc.uint(idSize));
    let byType = refs.get(ref.type);
    if (!byType) {
      byType = new Map<number, number[]>();
      refs.set(ref.type, byType);
    }
    appendTo(byType, from, to, 'references');
    capItems(byType.size, 'referencing items');
  }
}

function parseIpma(view: DataView, box: BoxHeader, assoc: Map<number, number[]>): void {
  const c = cursorOf(view, box);
  const { version, flags } = fullBoxHeader(c);
  const idSize = version < 1 ? 2 : 4;
  const count = c.u32();
  capItems(count, 'ipma entries');
  capCount(c, count, idSize + 1, 'ipma entry');
  for (let i = 0; i < count; i++) {
    const id = c.uint(idSize);
    const n = c.u8();
    const indices: number[] = [];
    for (let j = 0; j < n; j++) indices.push(flags & 1 ? c.u16() & 0x7fff : c.u8() & 0x7f);
    appendTo(assoc, id, indices, 'property associations');
  }
}

function parseIlocItem(
  c: BoundedCursor,
  version: number,
  sizes: { offset: number; length: number; base: number; index: number },
): [number, ItemLocation] {
  const id = version < 2 ? c.u16() : c.u32();
  const method = version >= 1 ? c.u16() & 0xf : 0;
  const external = c.u16() !== 0;
  const base = c.uint(sizes.base);
  const extentCount = c.u16();
  const extentBytes = sizes.index + sizes.offset + sizes.length;
  // Zero-size extent fields carry no data: more than one such extent is meaningless (T2 review).
  if (extentBytes === 0 && extentCount > 1) malformed('iloc zero-size extents');
  if (extentCount > MAX_EXTENTS_PER_ITEM) malformed('too many iloc extents');
  // A single zero-size extent occupies no bytes and may legally end the box.
  if (extentBytes > 0) capCount(c, extentCount, extentBytes, 'iloc extent');
  const extents: ItemExtent[] = [];
  for (let e = 0; e < extentCount; e++) {
    c.uint(sizes.index);
    const offset = base + c.uint(sizes.offset);
    const length = c.uint(sizes.length);
    if (!Number.isSafeInteger(offset)) malformed('iloc offset');
    extents.push({ offset, length });
  }
  return [id, { method, external, extents }];
}

/** ISO/IEC 14496-12 §8.11.3 ItemLocationBox (versions 0, 1, 2). */
function parseIloc(view: DataView, box: BoxHeader, out: Map<number, ItemLocation>): void {
  const c = cursorOf(view, box);
  const { version } = fullBoxHeader(c);
  if (version > 2) malformed(`iloc version ${String(version)}`);
  const packed = c.u16();
  const sizes = {
    offset: (packed >> 12) & 0xf,
    length: (packed >> 8) & 0xf,
    base: (packed >> 4) & 0xf,
    index: version >= 1 ? packed & 0xf : 0,
  };
  const count = version < 2 ? c.u16() : c.u32();
  capItems(count, 'iloc items');
  // Minimum per item: id + (method) + data_reference_index + extent_count.
  capCount(c, count, (version < 2 ? 2 : 4) + (version >= 1 ? 2 : 0) + 4 + sizes.base, 'iloc item');
  for (let i = 0; i < count; i++) {
    const [id, loc] = parseIlocItem(c, version, sizes);
    out.set(id, loc);
  }
}

/** Copy of `[start, end)` of a DataView (own ArrayBuffer). */
function copyBytes(view: DataView, start: number, end: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array(view.buffer, view.byteOffset + start, end - start).slice();
}

function i32(c: BoundedCursor): number {
  const v = c.u32();
  return v > 0x7fffffff ? v - 0x1_0000_0000 : v;
}

function parseProperty(view: DataView, box: BoxHeader): HeifProperty {
  const c = cursorOf(view, box);
  switch (box.type) {
    case 'ispe': {
      fullBoxHeader(c);
      return { type: 'ispe', widthPx: c.u32(), heightPx: c.u32() };
    }
    case 'irot':
      return { type: 'irot', ccwDeg: ((c.u8() & 3) * 90) as 0 | 90 | 180 | 270 };
    case 'imir':
      return { type: 'imir', axis: (c.u8() & 1) as 0 | 1 };
    case 'clap':
      return {
        type: 'clap',
        widthN: c.u32(),
        widthD: c.u32(),
        heightN: c.u32(),
        heightD: c.u32(),
        horizOffN: i32(c),
        horizOffD: c.u32(),
        vertOffN: i32(c),
        vertOffD: c.u32(),
      };
    case 'hvcC':
      return {
        type: 'hvcC',
        record: copyBytes(view, box.contentStart, box.end),
      };
    default:
      return { type: 'other', fourcc: box.type };
  }
}

type Parts = {
  primaryId: number | null;
  types: Map<number, string>;
  refs: MutableRefs;
  props: BoxHeader[];
  assoc: Map<number, number[]>;
  locations: Map<number, ItemLocation>;
  idat: BoxHeader | null;
};

function collectParts(view: DataView): Parts {
  const top = new BoundedCursor(view, 0, view.byteLength);
  const meta = readChildHeader(top);
  if (meta.type !== 'meta') malformed('expected meta');
  const parts: Parts = {
    primaryId: null,
    types: new Map(),
    refs: new Map(),
    props: [],
    assoc: new Map(),
    locations: new Map(),
    idat: null,
  };
  // meta is a FullBox: 4 bytes version/flags before its children.
  for (const box of children(view, meta.contentStart + 4, meta.end)) {
    if (box.type === 'pitm') parts.primaryId = parsePitm(view, box);
    else if (box.type === 'iinf') parseIinf(view, box, parts.types);
    else if (box.type === 'iref') parseIref(view, box, parts.refs);
    else if (box.type === 'iloc') parseIloc(view, box, parts.locations);
    else if (box.type === 'idat') parts.idat = box;
    else if (box.type === 'iprp') {
      for (const p of children(view, box.contentStart, box.end)) {
        if (p.type === 'ipco') parts.props = [...children(view, p.contentStart, p.end)];
        else if (p.type === 'ipma') parseIpma(view, p, parts.assoc);
      }
    }
  }
  return parts;
}

/** Parses an in-memory `meta` box (starting at offset 0 of `view`). */
export function parseHeifMeta(view: DataView): HeifMeta {
  const parts = collectParts(view);
  if (parts.primaryId === null) malformed('no primary item');
  const ids = new Set<number>([parts.primaryId, ...parts.types.keys(), ...parts.assoc.keys()]);
  const parsedProps = new Map<number, HeifProperty>();
  const propAt = (idx: number): HeifProperty | null => {
    const box = parts.props[idx - 1];
    if (!box) return null;
    let p = parsedProps.get(idx);
    if (!p) {
      p = parseProperty(view, box);
      parsedProps.set(idx, p);
    }
    return p;
  };
  const items = new Map<number, HeifItem>();
  for (const id of ids) {
    const properties = (parts.assoc.get(id) ?? []).flatMap((idx) => {
      const p = propAt(idx);
      return p ? [p] : [];
    });
    items.set(id, {
      id,
      type: parts.types.get(id) ?? '????',
      properties,
      location: parts.locations.get(id) ?? null,
    });
  }
  const idat = parts.idat ? copyBytes(view, parts.idat.contentStart, parts.idat.end) : null;
  return { primaryId: parts.primaryId, items, refs: parts.refs, idat };
}

/**
 * Reads and parses the `meta` box of a HEIF file.
 *
 * @throws AppError `E_DECODE_FAILED` when the container or the boxes are malformed
 */
export async function readHeifMeta(file: Blob, prefix?: DataView): Promise<HeifMeta> {
  return parseHeifMeta(await readMetaBox(file, prefix));
}

/** The item `id`, or `E_DECODE_FAILED`. */
export function heifItem(meta: HeifMeta, id: number): HeifItem {
  return meta.items.get(id) ?? malformed(`missing item ${String(id)}`);
}

/** `ispe` of an item (stored size before transforms), or null. */
export function itemSpatialExtent(item: HeifItem): { widthPx: number; heightPx: number } | null {
  const ispe = item.properties.find((p) => p.type === 'ispe');
  return ispe && ispe.widthPx > 0 && ispe.heightPx > 0
    ? { widthPx: ispe.widthPx, heightPx: ispe.heightPx }
    : null;
}

/** `hvcC` record of an item, or null. */
export function itemHvcC(item: HeifItem): Uint8Array<ArrayBuffer> | null {
  const p = item.properties.find((x) => x.type === 'hvcC');
  return p ? p.record : null;
}

/** Items whose `thmb` reference points to the primary item. */
export function thumbnailItems(meta: HeifMeta): HeifItem[] {
  const out: HeifItem[] = [];
  for (const [from, to] of meta.refs.get('thmb') ?? []) {
    const item = meta.items.get(from);
    if (item && to.includes(meta.primaryId)) out.push(item);
  }
  return out;
}

/** Byte length of one extent after resolving `length == 0` ("to the end of the data"). */
function extentLength(e: ItemExtent, dataSize: number, single: boolean): number {
  if (e.length !== 0) return e.length;
  if (!single) malformed('iloc zero-length extent among several');
  if (e.offset > dataSize) malformed('iloc extent offset past the data');
  return dataSize - e.offset;
}

/**
 * Byte length of item `id`'s data without reading it.
 *
 * @throws AppError `E_DECODE_FAILED` for external data, method 2 or extents past the data
 */
export function itemDataLength(meta: HeifMeta, id: number, fileSize: number): number {
  return resolveExtents(meta, id, fileSize).total;
}

type ResolvedExtents = {
  readonly loc: ItemLocation;
  readonly lengths: ReadonlyArray<number>;
  readonly total: number;
  /** `idat` content for construction method 1; null = the file. */
  readonly source: Uint8Array<ArrayBuffer> | null;
};

function resolveExtents(meta: HeifMeta, id: number, fileSize: number): ResolvedExtents {
  const loc = heifItem(meta, id).location ?? malformed(`item ${String(id)} has no iloc entry`);
  if (loc.external) malformed('external data reference');
  if (loc.method !== 0 && loc.method !== 1) malformed(`construction method ${String(loc.method)}`);
  const source = loc.method === 0 ? null : (meta.idat ?? malformed('no idat box'));
  const dataSize = source ? source.length : fileSize;
  const single = loc.extents.length === 1;
  const lengths = loc.extents.map((e) => extentLength(e, dataSize, single));
  loc.extents.forEach((e, i) => {
    if (e.offset + (lengths[i] ?? 0) > dataSize) malformed('item extent past the end of the data');
  });
  return { loc, lengths, total: lengths.reduce((sum, n) => sum + n, 0), source };
}

/**
 * Reads the data of item `id` (construction method 0 from the file, 1 from `idat`).
 * The concatenated length must equal the extents' length (a truncated file throws).
 *
 * @throws AppError `E_DECODE_FAILED` for external data, method 2, truncation, or > `maxBytes`
 */
export async function readItemData(
  file: Blob,
  meta: HeifMeta,
  id: number,
  maxBytes: number = MAX_ITEM_BYTES,
): Promise<Uint8Array<ArrayBuffer>> {
  const { loc, lengths, total, source } = resolveExtents(meta, id, file.size);
  if (total > maxBytes) malformed('item data too large');
  const out = new Uint8Array(total);
  let at = 0;
  for (const [i, e] of loc.extents.entries()) {
    const n = lengths[i] ?? 0;
    const chunk = source
      ? source.subarray(e.offset, e.offset + n)
      : new Uint8Array(await file.slice(e.offset, e.offset + n).arrayBuffer());
    if (chunk.length !== n) malformed('item extent truncated');
    out.set(chunk, at);
    at += n;
  }
  return out;
}

/** HEIF `grid` descriptor (ImageGrid, ISO/IEC 23008-12 §6.6.2.3). */
export type HeifGrid = {
  readonly rows: number;
  readonly columns: number;
  readonly widthPx: number;
  readonly heightPx: number;
};

/** Parses a `grid` item's data. */
export function parseGrid(data: Uint8Array<ArrayBuffer>): HeifGrid {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const c = new BoundedCursor(view, 0, view.byteLength);
  if (c.u8() !== 0) malformed('grid version');
  const wide = (c.u8() & 1) === 1;
  const rows = c.u8() + 1;
  const columns = c.u8() + 1;
  const widthPx = wide ? c.u32() : c.u16();
  const heightPx = wide ? c.u32() : c.u16();
  if (widthPx === 0 || heightPx === 0) malformed('grid zero size');
  return { rows, columns, widthPx, heightPx };
}
