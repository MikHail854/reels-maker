/**
 * Offline reverse geocoding (prd 3.10): decodes the grid-indexed GeoNames dataset built by
 * `tools/geo/build_geo.py` (shipped as `@trip-pack/assets/geo/cities.bin`) and finds the nearest
 * city of a coordinate. Pure: the dataset is injected as an `ArrayBuffer`; no network, no I/O.
 *
 * Binary format v1 (little-endian, sections 4-byte aligned; see build_geo.py for the full spec):
 * header (32 B: magic "TPGE", u16 version, u16 0, u32 cellMicroDeg, u32 cityCount N,
 * u32 countryCount C, u32 stringCount S, u32 stringBytes B, u32 0) · cellOffsets u32[rows·cols+1]
 * · cityLat i32[N] · cityLon i32[N] (microdegrees) · cityName u32[N] · cityCountry u16[N]
 * (0xFFFF = none) + pad · countryName u32[C] · stringOffsets u32[S+1] · UTF-8 bytes[B] (EOF).
 */
import { GEO_COUNTRY_FALLBACK_KM, GEO_MAX_CITY_DISTANCE_KM } from '../constants';
import { AppError } from '../types/errors';
import type { Place } from '../types/plan';

/** Mean Earth radius (IUGG), km. */
export const EARTH_RADIUS_KM = 6371.0088;

/** Magic bytes "TPGE" of the dataset file. */
export const GEO_DATASET_MAGIC = 'TPGE';
/** Supported dataset format version. */
export const GEO_DATASET_VERSION = 1;

const HEADER_BYTES = 32;
const MICRO = 1_000_000;
const NO_COUNTRY = 0xffff;
const DEG = Math.PI / 180;
/** Window margin (degrees) absorbing float rounding at the search-window edges. */
const WINDOW_EPSILON_DEG = 1e-6;

/** Decoded, immutable reverse-geocoding dataset. Create with {@link decodeGeoDataset}. */
export type GeoDataset = {
  readonly cellDeg: number;
  readonly rows: number;
  readonly cols: number;
  /** Cities of cell `k = row·cols + col` are `[cellOffsets[k], cellOffsets[k+1])`. */
  readonly cellOffsets: Readonly<Uint32Array>;
  /** Latitude per city, degrees. */
  readonly latDeg: Readonly<Float64Array>;
  /** Longitude per city, degrees in [-180, 180]. */
  readonly lonDeg: Readonly<Float64Array>;
  readonly cityName: ReadonlyArray<string>;
  /** Country name per city, `null` when the dataset has no country for it. */
  readonly cityCountry: ReadonlyArray<string | null>;
};

function malformed(reason: string): AppError {
  return new AppError('E_INTERNAL', `Malformed geo dataset: ${reason}`, { details: { reason } });
}

/** Sequential little-endian reader with bounds checks (throws `E_INTERNAL` on overrun). */
class Reader {
  private offset = 0;
  private readonly view: DataView;

  constructor(buffer: ArrayBuffer) {
    this.view = new DataView(buffer);
  }

  get position(): number {
    return this.offset;
  }

  private take(bytes: number, what: string): number {
    if (this.offset + bytes > this.view.byteLength) throw malformed(`truncated ${what}`);
    const at = this.offset;
    this.offset += bytes;
    return at;
  }

  u16s(count: number, what: string): Uint16Array {
    const at = this.take(count * 2, what);
    const out = new Uint16Array(count);
    for (let i = 0; i < count; i++) out[i] = this.view.getUint16(at + i * 2, true);
    return out;
  }

  u32s(count: number, what: string): Uint32Array {
    const at = this.take(count * 4, what);
    const out = new Uint32Array(count);
    for (let i = 0; i < count; i++) out[i] = this.view.getUint32(at + i * 4, true);
    return out;
  }

  microDegrees(count: number, limitDeg: number, what: string): Float64Array {
    const at = this.take(count * 4, what);
    const out = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      const value = this.view.getInt32(at + i * 4, true) / MICRO;
      if (Math.abs(value) > limitDeg) throw malformed(`${what} out of range`);
      out[i] = value;
    }
    return out;
  }

  bytes(count: number, what: string): Uint8Array {
    const at = this.take(count, what);
    return new Uint8Array(this.view.buffer, at, count);
  }

  align4(): void {
    this.offset += -this.offset & 3;
  }
}

type Header = {
  readonly cellMicroDeg: number;
  readonly cityCount: number;
  readonly countryCount: number;
  readonly stringCount: number;
  readonly stringBytes: number;
};

function readHeader(buffer: ArrayBuffer): Header {
  if (buffer.byteLength < HEADER_BYTES) throw malformed('truncated header');
  const view = new DataView(buffer);
  const magic = String.fromCharCode(
    view.getUint8(0),
    view.getUint8(1),
    view.getUint8(2),
    view.getUint8(3),
  );
  if (magic !== GEO_DATASET_MAGIC) throw malformed('bad magic');
  const version = view.getUint16(4, true);
  if (version !== GEO_DATASET_VERSION) throw malformed(`unsupported version ${version}`);
  if (view.getUint16(6, true) !== 0 || view.getUint32(28, true) !== 0) {
    throw malformed('reserved header fields must be 0');
  }
  const cellMicroDeg = view.getUint32(8, true);
  if (cellMicroDeg === 0 || (180 * MICRO) % cellMicroDeg !== 0 || (360 * MICRO) % cellMicroDeg) {
    throw malformed('cell size must divide 180° and 360°');
  }
  return {
    cellMicroDeg,
    cityCount: view.getUint32(12, true),
    countryCount: view.getUint32(16, true),
    stringCount: view.getUint32(20, true),
    stringBytes: view.getUint32(24, true),
  };
}

/** Checks that `offsets` starts at 0, never decreases and ends at `total`. */
function checkOffsets(offsets: Uint32Array, total: number, what: string): void {
  let prev = 0;
  for (const value of offsets) {
    if (value < prev) throw malformed(`${what} not monotonic`);
    prev = value;
  }
  if (offsets[0] !== 0 || prev !== total) throw malformed(`${what} do not cover the data`);
}

/** Strict UTF-8 decoder (core has no `TextDecoder`: ES2022 lib, Hermes). */
function decodeUtf8(bytes: Uint8Array, start: number, end: number): string {
  let out = '';
  let i = start;
  while (i < end) {
    const b0 = bytes[i] ?? 0;
    // Lead bytes 0x80–0xC1 (continuation / overlong) and ≥ 0xF5 (beyond U+10FFFF) are invalid.
    const length =
      b0 < 0x80 ? 1 : b0 >= 0xf5 ? 0 : b0 >= 0xf0 ? 4 : b0 >= 0xe0 ? 3 : b0 >= 0xc2 ? 2 : 0;
    if (length === 0 || i + length > end) throw malformed('invalid UTF-8');
    let code = length === 1 ? b0 : b0 & (0xff >> (length + 1));
    for (let k = 1; k < length; k++) {
      const b = bytes[i + k] ?? 0;
      if ((b & 0xc0) !== 0x80) throw malformed('invalid UTF-8');
      code = (code << 6) | (b & 0x3f);
    }
    const minCode = [0, 0, 0x80, 0x800, 0x10000][length] ?? 0;
    const isSurrogate = code >= 0xd800 && code <= 0xdfff;
    if (code < minCode || code > 0x10ffff || isSurrogate) throw malformed('invalid UTF-8');
    out += String.fromCodePoint(code);
    i += length;
  }
  return out;
}

function readStrings(reader: Reader, header: Header): ReadonlyArray<string> {
  const offsets = reader.u32s(header.stringCount + 1, 'string offsets');
  checkOffsets(offsets, header.stringBytes, 'string offsets');
  const bytes = reader.bytes(header.stringBytes, 'string bytes');
  const strings: string[] = [];
  for (let i = 0; i < header.stringCount; i++) {
    strings.push(decodeUtf8(bytes, offsets[i] ?? 0, offsets[i + 1] ?? 0));
  }
  return strings;
}

function stringAt(strings: ReadonlyArray<string>, index: number, what: string): string {
  const value = strings[index];
  if (value === undefined || value.length === 0) throw malformed(`bad ${what} string index`);
  return value;
}

/**
 * Decodes and validates a geo dataset (format v1, see the module JSDoc and
 * `tools/geo/build_geo.py`). Decode once and reuse the result for all lookups.
 *
 * @param buffer the whole dataset file (e.g. `@trip-pack/assets/geo/cities.bin`), not modified
 * @throws AppError `E_INTERNAL` (details.reason) when the buffer is truncated, has trailing bytes,
 *   a wrong magic/version/cell size, inconsistent offsets or indices, or invalid UTF-8 — the
 *   dataset ships with the app, so a malformed one is a bug, not a user error.
 */
export function decodeGeoDataset(buffer: ArrayBuffer): GeoDataset {
  const header = readHeader(buffer);
  const reader = new Reader(buffer);
  reader.bytes(HEADER_BYTES, 'header');
  const rows = (180 * MICRO) / header.cellMicroDeg;
  const cols = (360 * MICRO) / header.cellMicroDeg;
  const cellOffsets = reader.u32s(rows * cols + 1, 'cell offsets');
  checkOffsets(cellOffsets, header.cityCount, 'cell offsets');
  const latDeg = reader.microDegrees(header.cityCount, 90, 'latitude');
  const lonDeg = reader.microDegrees(header.cityCount, 180, 'longitude');
  const nameIndex = reader.u32s(header.cityCount, 'city names');
  const countryIndex = reader.u16s(header.cityCount, 'city countries');
  reader.align4();
  const countryNameIndex = reader.u32s(header.countryCount, 'country names');
  const strings = readStrings(reader, header);
  if (reader.position !== buffer.byteLength) throw malformed('trailing bytes');

  const countries = Array.from(countryNameIndex, (i) => stringAt(strings, i, 'country'));
  return {
    cellDeg: header.cellMicroDeg / MICRO,
    rows,
    cols,
    cellOffsets,
    latDeg,
    lonDeg,
    cityName: Array.from(nameIndex, (i) => stringAt(strings, i, 'city')),
    cityCountry: Array.from(countryIndex, (i) => {
      if (i === NO_COUNTRY) return null;
      const country = countries[i];
      if (country === undefined) throw malformed('bad country index');
      return country;
    }),
  };
}

/**
 * Great-circle (haversine) distance between two points, km (sphere of {@link EARTH_RADIUS_KM}).
 * Inputs in degrees.
 */
export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const sinDLat = Math.sin(((lat2 - lat1) * DEG) / 2);
  const sinDLon = Math.sin(((lon2 - lon1) * DEG) / 2);
  const a = sinDLat * sinDLat + Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * sinDLon * sinDLon;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Maps any finite longitude to [-180, 180). */
function normalizeLon(lonDeg: number): number {
  const wrapped = (((lonDeg + 180) % 360) + 360) % 360;
  return wrapped - 180;
}

type Window = { rowMin: number; rowMax: number; cols: ReadonlyArray<number> };

/**
 * Grid cells that may hold a city within `radiusKm`: exact bounds from the haversine formula
 * (|Δlat| ≤ r/R; |Δlon| ≤ 2·asin(sin(r/2R) / cos φmax)), longitude wrapped at ±180°.
 */
function searchWindow(data: GeoDataset, lat: number, lon: number, radiusKm: number): Window {
  const dLat = radiusKm / EARTH_RADIUS_KM / DEG + WINDOW_EPSILON_DEG;
  const toRow = (l: number): number =>
    Math.min(data.rows - 1, Math.max(0, Math.floor((l + 90) / data.cellDeg)));
  const rowMin = toRow(lat - dLat);
  const rowMax = toRow(lat + dLat);
  const maxAbsLat = Math.min(90, Math.max(Math.abs(lat - dLat), Math.abs(lat + dLat)));
  const ratio = Math.sin(radiusKm / EARTH_RADIUS_KM / 2) / Math.cos(maxAbsLat * DEG);
  const all = (): number[] => Array.from({ length: data.cols }, (_, c) => c);
  if (!(ratio < 1)) return { rowMin, rowMax, cols: all() };
  const dLon = (2 * Math.asin(ratio)) / DEG + WINDOW_EPSILON_DEG;
  const colMin = Math.floor((lon - dLon + 180) / data.cellDeg);
  const colMax = Math.floor((lon + dLon + 180) / data.cellDeg);
  if (colMax - colMin + 1 >= data.cols) return { rowMin, rowMax, cols: all() };
  const cols: number[] = [];
  for (let c = colMin; c <= colMax; c++) cols.push(((c % data.cols) + data.cols) % data.cols);
  return { rowMin, rowMax, cols };
}

type Nearest = { readonly index: number; readonly distanceKm: number };

/** Nearest city within `radiusKm` (inclusive); equal distances → the lower dataset index. */
function findNearestCity(
  data: GeoDataset,
  lat: number,
  lon: number,
  radiusKm: number,
): Nearest | null {
  const { rowMin, rowMax, cols } = searchWindow(data, lat, lon, radiusKm);
  let best: Nearest | null = null;
  for (let row = rowMin; row <= rowMax; row++) {
    for (const col of cols) {
      const cell = row * data.cols + col;
      const end = data.cellOffsets[cell + 1] ?? 0;
      for (let i = data.cellOffsets[cell] ?? 0; i < end; i++) {
        const d = haversineKm(lat, lon, data.latDeg[i] ?? 0, data.lonDeg[i] ?? 0);
        if (d > radiusKm) continue;
        if (best === null || d < best.distanceKm || (d === best.distanceKm && i < best.index)) {
          best = { index: i, distanceKm: d };
        }
      }
    }
  }
  return best;
}

/**
 * Offline reverse geocoding of one coordinate (prd 3.10, prd 2.3).
 * - nearest city within {@link GEO_MAX_CITY_DISTANCE_KM} (inclusive) → `{ name, country }`
 *   (`country` is `null` if the dataset has none for that city);
 * - else the country of the nearest city within {@link GEO_COUNTRY_FALLBACK_KM} →
 *   `{ name: null, country }`;
 * - else (or invalid input: non-finite, |lat| > 90) → `null`.
 * Names are Russian when the dataset has them (prd 2.3). Equal distances → the lower dataset index
 * (dataset order: cell, population desc, geonameid). Longitude wraps at ±180°.
 *
 * @param latDeg latitude, degrees [-90, 90]
 * @param lonDeg longitude, degrees (any finite value; normalized to [-180, 180))
 */
export function reverseGeocode(data: GeoDataset, latDeg: number, lonDeg: number): Place | null {
  if (!Number.isFinite(latDeg) || !Number.isFinite(lonDeg) || Math.abs(latDeg) > 90) return null;
  const lon = normalizeLon(lonDeg);
  const city = findNearestCity(data, latDeg, lon, GEO_MAX_CITY_DISTANCE_KM);
  if (city !== null) {
    return {
      name: data.cityName[city.index] ?? null,
      country: data.cityCountry[city.index] ?? null,
    };
  }
  const fallback = findNearestCity(data, latDeg, lon, GEO_COUNTRY_FALLBACK_KM);
  const country = fallback === null ? null : (data.cityCountry[fallback.index] ?? null);
  return country === null ? null : { name: null, country };
}
