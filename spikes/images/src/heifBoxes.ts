/**
 * Minimal HEIF (ISO BMFF) `meta` parser: primary item, its size (`ispe`), rotation (`irot`)
 * and thumbnail items (`iref`/`thmb`). Enough to learn whether iPhone/Android HEICs carry a
 * usable thumbnail item for tier 1 (prd 3.2.1). Reads only the head of the file.
 */
export type HeifItemInfo = {
  id: number;
  type: string;
  widthPx: number | null;
  heightPx: number | null;
};
export type HeifInfo = {
  primary: HeifItemInfo | null;
  primaryRotationDeg: number;
  thumbnails: HeifItemInfo[];
  itemCount: number;
};

type Box = { type: string; start: number; content: number; end: number };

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

type MetaParts = {
  primaryId: number | null;
  types: Map<number, string>;
  thmb: Map<number, number[]>;
  props: Box[];
  assoc: Map<number, number[]>;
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

function parseIref(v: DataView, box: Box, thmb: Map<number, number[]>): void {
  const wide = v.getUint8(box.content) !== 0;
  for (const ref of children(v, box.content + 4, box.end)) {
    if (ref.type !== 'thmb') continue;
    let off = ref.content;
    const from = wide ? v.getUint32(off) : v.getUint16(off);
    off += wide ? 4 : 2;
    const count = v.getUint16(off);
    off += 2;
    const to: number[] = [];
    for (let i = 0; i < count; i++, off += wide ? 4 : 2)
      to.push(wide ? v.getUint32(off) : v.getUint16(off));
    thmb.set(from, to);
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

function parseMeta(v: DataView, meta: Box): MetaParts {
  const parts: MetaParts = {
    primaryId: null,
    types: new Map(),
    thmb: new Map(),
    props: [],
    assoc: new Map(),
  };
  for (const b of children(v, meta.content + 4, meta.end)) {
    if (b.type === 'pitm') {
      parts.primaryId =
        v.getUint8(b.content) === 0 ? v.getUint16(b.content + 4) : v.getUint32(b.content + 4);
    } else if (b.type === 'iinf') parseIinf(v, b, parts.types);
    else if (b.type === 'iref') parseIref(v, b, parts.thmb);
    else if (b.type === 'iprp') {
      for (const p of children(v, b.content, b.end)) {
        if (p.type === 'ipco') parts.props = children(v, p.content, p.end);
        else if (p.type === 'ipma') parseIpma(v, p, parts.assoc);
      }
    }
  }
  return parts;
}

function itemInfo(v: DataView, parts: MetaParts, id: number): HeifItemInfo {
  let widthPx: number | null = null;
  let heightPx: number | null = null;
  for (const idx of parts.assoc.get(id) ?? []) {
    const p = parts.props[idx - 1];
    if (p?.type === 'ispe') {
      widthPx = v.getUint32(p.content + 4);
      heightPx = v.getUint32(p.content + 8);
    }
  }
  return { id, type: parts.types.get(id) ?? '????', widthPx, heightPx };
}

function rotationOf(v: DataView, parts: MetaParts, id: number): number {
  for (const idx of parts.assoc.get(id) ?? []) {
    const p = parts.props[idx - 1];
    if (p?.type === 'irot') return (v.getUint8(p.content) & 3) * 90;
  }
  return 0;
}

/** Parses the HEIF header (first `headBytes` of the file). Returns null for non-HEIF input. */
export async function parseHeif(file: Blob, headBytes = 1024 * 1024): Promise<HeifInfo | null> {
  const v = new DataView(await file.slice(0, headBytes).arrayBuffer());
  const top = children(v, 0, v.byteLength);
  if (top[0]?.type !== 'ftyp') return null;
  const meta = top.find((b) => b.type === 'meta');
  if (!meta) return null;
  const parts = parseMeta(v, meta);
  const primaryId = parts.primaryId;
  const thumbnails: HeifItemInfo[] = [];
  for (const [from, to] of parts.thmb) {
    if (primaryId !== null && to.includes(primaryId)) thumbnails.push(itemInfo(v, parts, from));
  }
  return {
    primary: primaryId === null ? null : itemInfo(v, parts, primaryId),
    primaryRotationDeg: primaryId === null ? 0 : rotationOf(v, parts, primaryId),
    thumbnails,
    itemCount: parts.types.size,
  };
}
