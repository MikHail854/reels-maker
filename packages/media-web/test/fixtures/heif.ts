/**
 * HEIF container builder for decode tests: wraps the own-work HEVC pictures of `hevcStreams.ts`
 * into a single `hvc1` primary item or a `grid` of tiles, with optional `thmb` item and
 * `clap`/`irot`/`imir` properties (in the given `ipma` order). Real, decodable files (libheif).
 */
import { HEVC_STREAMS, type HevcStream } from './hevcStreams';
import { box, concat, fullBox, str, u16, u32, u8 } from './isobmff';

export { HEVC_STREAMS };

/** Transform property of the primary (or thumbnail) item. */
export type TransformSpec =
  | { readonly type: 'irot'; readonly ccwDeg: 0 | 90 | 180 | 270 }
  | { readonly type: 'imir'; readonly axis: 0 | 1 }
  | {
      readonly type: 'clap';
      readonly widthPx: number;
      readonly heightPx: number;
      /** Offset of the crop centre from the image centre (pixels). */
      readonly horizOff: number;
      readonly vertOff: number;
    };

/** Primary image: one picture or a grid of same-size pictures (row-major). */
export type PrimarySpec =
  | { readonly kind: 'item'; readonly stream: HevcStream }
  | {
      readonly kind: 'grid';
      readonly rows: number;
      readonly columns: number;
      readonly widthPx: number;
      readonly heightPx: number;
      readonly tiles: ReadonlyArray<HevcStream>;
    };

/** Options of {@link buildHeif}. */
export type HeifSpec = {
  readonly primary: PrimarySpec;
  readonly transforms?: ReadonlyArray<TransformSpec>;
  readonly thumbnail?: HevcStream;
  /** Adds an HDR gain-map item (`auxl` → primary, `auxC` hdrgainmap) like iPhone HEICs. */
  readonly gainMap?: HevcStream;
  readonly thumbnailTransforms?: ReadonlyArray<TransformSpec>;
  readonly mdatFirst?: boolean;
  /** Major brand + compatible brands; default `heic` + `mif1, heic`. */
  readonly brands?: ReadonlyArray<string>;
  /** Overrides the `iloc` extent of every grid tile (malformed-file tests). */
  readonly tileExtent?: { readonly offset: number; readonly length: number };
};

export function hexBytes(hex: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function base64Bytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Item ids: primary 1, thumbnail 100, gain map 200, grid tiles from 1000. */
export const FIRST_TILE_ID = 1000;
export const GAIN_MAP_ID = 200;

function isTile(id: number): boolean {
  return id >= FIRST_TILE_ID;
}

function i32(v: number): Uint8Array<ArrayBuffer> {
  return u32(v < 0 ? v + 0x1_0000_0000 : v);
}

function transformBox(t: TransformSpec): Uint8Array<ArrayBuffer> {
  if (t.type === 'irot') return box('irot', u8(t.ccwDeg / 90));
  if (t.type === 'imir') return box('imir', u8(t.axis));
  return box(
    'clap',
    u32(t.widthPx),
    u32(1),
    u32(t.heightPx),
    u32(1),
    i32(t.horizOff),
    u32(1),
    i32(t.vertOff),
    u32(1),
  );
}

type Item = {
  id: number;
  type: 'hvc1' | 'grid';
  /** Property boxes in ipma order. */
  props: Uint8Array<ArrayBuffer>[];
  /** Coded data (mdat) or grid descriptor (idat). */
  data: Uint8Array<ArrayBuffer>;
  inIdat: boolean;
};

function hvcItem(id: number, s: HevcStream, transforms: ReadonlyArray<TransformSpec> = []): Item {
  return {
    id,
    type: 'hvc1',
    props: [
      box('hvcC', hexBytes(s.hvcC)),
      fullBox('ispe', 0, 0, u32(s.widthPx), u32(s.heightPx)),
      ...transforms.map(transformBox),
    ],
    data: base64Bytes(s.data),
    inIdat: false,
  };
}

function items(spec: HeifSpec): { list: Item[]; refs: Uint8Array<ArrayBuffer>[] } {
  const list: Item[] = [];
  const refs: Uint8Array<ArrayBuffer>[] = [];
  const p = spec.primary;
  if (p.kind === 'item') list.push(hvcItem(1, p.stream, spec.transforms));
  else {
    const wide = p.widthPx > 0xffff || p.heightPx > 0xffff;
    const size = wide
      ? concat(u32(p.widthPx), u32(p.heightPx))
      : concat(u16(p.widthPx), u16(p.heightPx));
    list.push({
      id: 1,
      type: 'grid',
      props: [
        fullBox('ispe', 0, 0, u32(p.widthPx), u32(p.heightPx)),
        ...(spec.transforms ?? []).map(transformBox),
      ],
      data: concat(u8(0), u8(wide ? 1 : 0), u8(p.rows - 1), u8(p.columns - 1), size),
      inIdat: true,
    });
    p.tiles.forEach((t, i) => list.push(hvcItem(FIRST_TILE_ID + i, t)));
    refs.push(
      box('dimg', u16(1), u16(p.tiles.length), ...p.tiles.map((_, i) => u16(FIRST_TILE_ID + i))),
    );
  }
  if (spec.thumbnail) {
    list.push(hvcItem(100, spec.thumbnail, spec.thumbnailTransforms ?? spec.transforms));
    refs.push(box('thmb', u16(100), u16(1), u16(1)));
  }
  if (spec.gainMap) {
    // prd 3.2.5: an HDR gain map is an auxiliary image of the primary (`auxl`), never decoded
    const gain = hvcItem(GAIN_MAP_ID, spec.gainMap);
    gain.props.push(fullBox('auxC', 0, 0, str('urn:com:apple:photo:2020:aux:hdrgainmap'), u8(0)));
    list.push(gain);
    refs.push(box('auxl', u16(GAIN_MAP_ID), u16(1), u16(1)));
  }
  return { list, refs };
}

function buildMeta(
  list: Item[],
  refs: Uint8Array<ArrayBuffer>[],
  mdatDataStart: number,
  tileExtent?: HeifSpec['tileExtent'],
): Uint8Array<ArrayBuffer> {
  // ipco: one box per property occurrence (duplicates are fine for tests).
  const props: Uint8Array<ArrayBuffer>[] = [];
  const assoc = list.map((it) => it.props.map((p) => (props.push(p), props.length)));
  let mdatOff = mdatDataStart;
  let idatOff = 0;
  const locs = list.map((it) => {
    const off = it.inIdat ? idatOff : mdatOff;
    if (it.inIdat) idatOff += it.data.length;
    else mdatOff += it.data.length;
    const ext = tileExtent && isTile(it.id) ? tileExtent : null;
    return concat(
      u16(it.id),
      u16(it.inIdat ? 1 : 0),
      u16(0),
      u16(1),
      u32(ext ? ext.offset : off),
      u32(ext ? ext.length : it.data.length),
    );
  });
  const idat = concat(...list.filter((it) => it.inIdat).map((it) => it.data));
  const infe = (it: Item): Uint8Array<ArrayBuffer> =>
    fullBox('infe', 2, isTile(it.id) ? 1 : 0, u16(it.id), u16(0), str(it.type), u8(0));
  return fullBox(
    'meta',
    0,
    0,
    fullBox('hdlr', 0, 0, u32(0), str('pict'), u32(0), u32(0), u32(0), u8(0)),
    fullBox('pitm', 0, 0, u16(1)),
    fullBox('iinf', 0, 0, u16(list.length), ...list.map(infe)),
    fullBox('iloc', 1, 0, u16(0x4400), u16(list.length), ...locs),
    ...(refs.length > 0 ? [fullBox('iref', 0, 0, ...refs)] : []),
    ...(idat.length > 0 ? [box('idat', idat)] : []),
    box(
      'iprp',
      box('ipco', ...props),
      // > 127 properties need 15-bit indices (ipma flags & 1).
      fullBox(
        'ipma',
        0,
        props.length > 127 ? 1 : 0,
        u32(list.length),
        ...list.map((it, i) =>
          concat(
            u16(it.id),
            u8(assoc[i]?.length ?? 0),
            ...(assoc[i] ?? []).map((n) => (props.length > 127 ? u16(0x8000 | n) : u8(0x80 | n))),
          ),
        ),
      ),
    ),
  );
}

/** Builds a decodable HEIF file. */
export function buildHeif(spec: HeifSpec): Blob {
  const [major = 'heic', ...compat] = spec.brands ?? ['heic', 'mif1', 'heic'];
  const ftyp = box('ftyp', str(major), u32(0), ...compat.map(str));
  const { list, refs } = items(spec);
  const mdatBody = concat(...list.filter((it) => !it.inIdat).map((it) => it.data));
  if (spec.mdatFirst) {
    const mdat = box('mdat', mdatBody);
    return new Blob([ftyp, mdat, buildMeta(list, refs, ftyp.length + 8, spec.tileExtent)], {
      type: 'image/heic',
    });
  }
  const metaSize = buildMeta(list, refs, 0, spec.tileExtent).length;
  const meta = buildMeta(list, refs, ftyp.length + metaSize + 8, spec.tileExtent);
  return new Blob([ftyp, meta, box('mdat', mdatBody)], { type: 'image/heic' });
}

/** 2×2 grid of 64 px tiles: red, green / blue, white (same layout as `quad`). */
export function quadGrid(
  transforms: ReadonlyArray<TransformSpec> = [],
  extra: Partial<HeifSpec> = {},
): Blob {
  const s = HEVC_STREAMS;
  return buildHeif({
    primary: {
      kind: 'grid',
      rows: 2,
      columns: 2,
      widthPx: 128,
      heightPx: 128,
      tiles: [s.red64, s.green64, s.blue64, s.white64],
    },
    transforms,
    ...extra,
  });
}
