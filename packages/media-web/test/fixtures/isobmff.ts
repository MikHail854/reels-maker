/** Tiny ISO BMFF box writer for synthetic HEIF test files. */

export function concat(...parts: ReadonlyArray<Uint8Array>): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function u8(v: number): Uint8Array<ArrayBuffer> {
  return Uint8Array.of(v & 0xff);
}

export function u16(v: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v);
  return b;
}

export function u32(v: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v);
  return b;
}

export function str(s: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(s);
}

export function box(type: string, ...content: ReadonlyArray<Uint8Array>): Uint8Array<ArrayBuffer> {
  const body = concat(...content);
  return concat(u32(8 + body.length), str(type), body);
}

export function fullBox(
  type: string,
  version: number,
  flags: number,
  ...content: ReadonlyArray<Uint8Array>
): Uint8Array<ArrayBuffer> {
  return box(type, u8(version), u8(flags >> 16), u8(flags >> 8), u8(flags), ...content);
}
