/**
 * Test-only encoder of the geo dataset format v1 (mirrors tools/geo/build_geo.py), used to build
 * small synthetic datasets with exactly known content.
 */

/** One synthetic city; `country` is an index into `countries` or `null` (none). */
export type FixtureCity = {
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  readonly country: number | null;
};

export type FixtureDataset = {
  readonly cellDeg?: number;
  readonly countries: ReadonlyArray<string>;
  /** Order within a cell is kept (the builder orders by population desc there). */
  readonly cities: ReadonlyArray<FixtureCity>;
};

const MICRO = 1_000_000;

/** UTF-8 encoder (core tests run without DOM typings). */
export function encodeUtf8(text: string): number[] {
  const out: number[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
  }
  return out;
}

class Writer {
  private readonly bytes: number[] = [];
  private readonly view = new DataView(new ArrayBuffer(4));

  private push(size: number, write: (v: DataView) => void): void {
    write(this.view);
    for (let i = 0; i < size; i++) this.bytes.push(this.view.getUint8(i));
  }

  u8s(values: ReadonlyArray<number>): void {
    this.bytes.push(...values);
  }
  u16(value: number): void {
    this.push(2, (v) => v.setUint16(0, value, true));
  }
  u32(value: number): void {
    this.push(4, (v) => v.setUint32(0, value, true));
  }
  i32(value: number): void {
    this.push(4, (v) => v.setInt32(0, value, true));
  }
  align4(): void {
    while (this.bytes.length % 4 !== 0) this.bytes.push(0);
  }
  toArrayBuffer(): ArrayBuffer {
    return new Uint8Array(this.bytes).buffer;
  }
}

function cellOf(latMicro: number, lonMicro: number, cell: number, rows: number, cols: number) {
  const row = Math.min(Math.floor((latMicro + 90 * MICRO) / cell), rows - 1);
  const col = Math.floor((lonMicro + 180 * MICRO) / cell) % cols;
  return row * cols + col;
}

/** Encodes a synthetic dataset into the binary format v1. */
export function encodeGeoDataset(dataset: FixtureDataset): ArrayBuffer {
  const cell = Math.round((dataset.cellDeg ?? 1) * MICRO);
  const rows = (180 * MICRO) / cell;
  const cols = (360 * MICRO) / cell;
  const strings: string[] = [];
  const intern = (s: string): number => {
    const at = strings.indexOf(s);
    return at >= 0 ? at : strings.push(s) - 1;
  };
  const countryNames = dataset.countries.map(intern);
  const cities = dataset.cities
    .map((c) => ({
      ...c,
      latMicro: Math.round(c.lat * MICRO),
      lonMicro: Math.round(c.lon * MICRO),
    }))
    .map((c, order) => ({ ...c, order, cell: cellOf(c.latMicro, c.lonMicro, cell, rows, cols) }))
    .sort((a, b) => a.cell - b.cell || a.order - b.order);
  const names = cities.map((c) => intern(c.name));
  const encoded = strings.map(encodeUtf8);
  const byteLength = encoded.reduce((sum, e) => sum + e.length, 0);

  const w = new Writer();
  w.u8s([0x54, 0x50, 0x47, 0x45]); // "TPGE"
  w.u16(1);
  w.u16(0);
  for (const v of [cell, cities.length, countryNames.length, strings.length, byteLength, 0]) {
    w.u32(v);
  }
  let offset = 0;
  for (let k = 0; k <= rows * cols; k++) {
    w.u32(offset);
    while (offset < cities.length && cities[offset]?.cell === k) offset++;
  }
  for (const c of cities) w.i32(c.latMicro);
  for (const c of cities) w.i32(c.lonMicro);
  for (const n of names) w.u32(n);
  for (const c of cities) w.u16(c.country ?? 0xffff);
  w.align4();
  for (const n of countryNames) w.u32(n);
  let at = 0;
  w.u32(0);
  for (const e of encoded) w.u32((at += e.length));
  for (const e of encoded) w.u8s(e);
  return w.toArrayBuffer();
}
