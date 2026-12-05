/**
 * Display size of a HEIF/HEIC image from its boxes: primary item (`pitm`) → its `ispe`
 * (image spatial extents) and `irot` (rotation) properties (`iprp/ipco` + `ipma`).
 * `imir` (mirror) does not change the size. EXIF `Orientation` is NOT applied: in HEIF the
 * transform properties are authoritative and browsers apply them when decoding (prd 2.2: size
 * after orientation, applied once).
 *
 * Only box headers and the `meta` box are read (via `Blob.slice`); top-level boxes are walked by
 * their headers, so `mdat` may precede `meta`. All reads are bounds-checked (`E_DECODE_FAILED`).
 */
import { BoundedCursor, malformed, readBytes } from './bytes';

/** Upper bound of a `meta` box we read; real iPhone `meta` boxes are a few KB. */
const MAX_META_BYTES = 4 * 1024 * 1024;
/** Upper bound of top-level boxes walked before giving up. */
const MAX_TOP_LEVEL_BOXES = 64;

type BoxHeader = { readonly type: string; readonly contentStart: number; readonly end: number };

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

/** Finds the top-level `meta` box by walking box headers with small `Blob.slice` reads. */
async function readMetaBox(file: Blob): Promise<DataView> {
  let offset = 0;
  for (let i = 0; i < MAX_TOP_LEVEL_BOXES && offset + 8 <= file.size; i++) {
    const head = await readBytes(file, offset, 16);
    const c = new BoundedCursor(head, 0, head.byteLength);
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
      return readBytes(file, offset, size);
    }
    offset += size;
  }
  return malformed('no meta box');
}

type MetaProps = {
  primaryId: number | null;
  /** ipco properties in order (index 1-based in ipma). */
  props: BoxHeader[];
  assoc: Map<number, number[]>;
};

function parsePitm(view: DataView, box: BoxHeader): number {
  const c = new BoundedCursor(view, box.contentStart, box.end);
  const version = c.u8();
  c.skip(3);
  return version === 0 ? c.u16() : c.u32();
}

function parseIpma(view: DataView, box: BoxHeader, assoc: Map<number, number[]>): void {
  const c = new BoundedCursor(view, box.contentStart, box.end);
  const version = c.u8();
  const flags = (c.u8() << 16) | (c.u8() << 8) | c.u8();
  const idSize = version < 1 ? 2 : 4;
  const count = c.u32();
  if (count * (idSize + 1) > c.remaining) malformed('ipma entry count');
  for (let i = 0; i < count; i++) {
    const id = c.uint(idSize);
    const n = c.u8();
    const indices: number[] = [];
    for (let j = 0; j < n; j++) {
      indices.push(flags & 1 ? c.u16() & 0x7fff : c.u8() & 0x7f);
    }
    assoc.set(id, indices);
  }
}

function parseMeta(view: DataView): MetaProps {
  const top = new BoundedCursor(view, 0, view.byteLength);
  const meta = readChildHeader(top);
  if (meta.type !== 'meta') malformed('expected meta');
  const out: MetaProps = { primaryId: null, props: [], assoc: new Map() };
  // meta is a FullBox: 4 bytes version/flags before its children.
  for (const box of children(view, meta.contentStart + 4, meta.end)) {
    if (box.type === 'pitm') out.primaryId = parsePitm(view, box);
    if (box.type !== 'iprp') continue;
    for (const p of children(view, box.contentStart, box.end)) {
      if (p.type === 'ipco') out.props = [...children(view, p.contentStart, p.end)];
      else if (p.type === 'ipma') parseIpma(view, p, out.assoc);
    }
  }
  return out;
}

/** Image size before and after the `irot` rotation of the primary item. */
export type HeifSize = {
  readonly widthPx: number;
  readonly heightPx: number;
  /** Counter-clockwise rotation from `irot`: 0/90/180/270. */
  readonly rotationDeg: number;
};

/**
 * Size of the primary HEIF image after `irot` (prd 2.2).
 *
 * @throws AppError `E_DECODE_FAILED` when the boxes are malformed or the size is missing
 */
export async function readHeifSize(file: Blob): Promise<HeifSize> {
  const view = await readMetaBox(file);
  const meta = parseMeta(view);
  if (meta.primaryId === null) malformed('no primary item');
  let ispe: { w: number; h: number } | null = null;
  let rotationDeg = 0;
  for (const idx of meta.assoc.get(meta.primaryId) ?? []) {
    const prop = meta.props[idx - 1];
    if (!prop) continue;
    const c = new BoundedCursor(view, prop.contentStart, prop.end);
    if (prop.type === 'ispe') {
      c.skip(4); // version + flags
      ispe = { w: c.u32(), h: c.u32() };
    } else if (prop.type === 'irot') {
      rotationDeg = (c.u8() & 3) * 90;
    }
  }
  if (!ispe || ispe.w === 0 || ispe.h === 0) return malformed('primary item has no ispe');
  const swap = rotationDeg === 90 || rotationDeg === 270;
  return {
    widthPx: swap ? ispe.h : ispe.w,
    heightPx: swap ? ispe.w : ispe.h,
    rotationDeg,
  };
}
