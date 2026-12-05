/**
 * Bounded byte access for header parsers (image size, HEIF boxes). Files are read only through
 * `Blob.slice` (prd 3.13, never whole files); every read is bounds-checked and a malformed header
 * raises `E_DECODE_FAILED` instead of reading past a box or returning garbage.
 */
import { AppError } from '@trip-pack/core';

/** Reads `length` bytes at `offset` (clamped to the blob end) via `Blob.slice`. */
export async function readBytes(blob: Blob, offset: number, length: number): Promise<DataView> {
  const end = Math.min(blob.size, offset + length);
  if (offset < 0 || offset >= end) return new DataView(new ArrayBuffer(0));
  return new DataView(await blob.slice(offset, end).arrayBuffer());
}

/** Throws the header-parse error (item → `decode_failed`). */
export function malformed(what: string): never {
  throw new AppError('E_DECODE_FAILED', `Malformed media header: ${what}`, {
    details: { reason: what },
  });
}

/**
 * Big-endian cursor over `[start, end)` of a DataView. Any read beyond `end` throws
 * `E_DECODE_FAILED`.
 */
export class BoundedCursor {
  private pos: number;

  constructor(
    readonly view: DataView,
    start: number,
    readonly end: number,
  ) {
    if (start < 0 || end > view.byteLength || start > end) malformed('cursor range');
    this.pos = start;
  }

  get offset(): number {
    return this.pos;
  }

  get remaining(): number {
    return this.end - this.pos;
  }

  private take(n: number): number {
    if (n < 0 || this.pos + n > this.end) malformed('read past box end');
    const at = this.pos;
    this.pos += n;
    return at;
  }

  skip(n: number): void {
    this.take(n);
  }

  u8(): number {
    return this.view.getUint8(this.take(1));
  }

  u16(): number {
    return this.view.getUint16(this.take(2));
  }

  u32(): number {
    return this.view.getUint32(this.take(4));
  }

  /** Unsigned 64-bit; throws when the value exceeds `Number.MAX_SAFE_INTEGER`. */
  u64(): number {
    const v = this.view.getBigUint64(this.take(8));
    if (v > BigInt(Number.MAX_SAFE_INTEGER)) malformed('64-bit value too large');
    return Number(v);
  }

  /** Unsigned integer of 0/1/2/4/8 bytes (ISOBMFF variable-size fields). */
  uint(size: number): number {
    switch (size) {
      case 0:
        return 0;
      case 1:
        return this.u8();
      case 2:
        return this.u16();
      case 4:
        return this.u32();
      case 8:
        return this.u64();
      default:
        return malformed(`field size ${String(size)}`);
    }
  }

  fourcc(): string {
    const at = this.take(4);
    let s = '';
    for (let i = 0; i < 4; i++) s += String.fromCharCode(this.view.getUint8(at + i));
    return s;
  }
}
