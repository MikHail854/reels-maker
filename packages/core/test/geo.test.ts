// Test-only Node access: reads the shipped dataset file and times lookups.
// eslint-disable-next-line no-restricted-imports -- the real dataset lives in packages/assets
import { readFileSync } from 'node:fs';
// eslint-disable-next-line no-restricted-imports -- micro-benchmark clock
import { performance } from 'node:perf_hooks';

import { describe, expect, it } from 'vitest';

import {
  decodeGeoDataset,
  EARTH_RADIUS_KM,
  type GeoDataset,
  haversineKm,
  reverseGeocode,
} from '../src/chapters/geo';
import { GEO_COUNTRY_FALLBACK_KM, GEO_MAX_CITY_DISTANCE_KM } from '../src/constants';
import { AppError } from '../src/types/errors';
import { placeSchema } from '../src/types/plan';
import { mulberry32 } from '../src/rng';
import { encodeGeoDataset, type FixtureDataset } from './geoFixture';

/** Degrees of latitude per km along a meridian. */
const DEG_PER_KM = 180 / (Math.PI * EARTH_RADIUS_KM);

const COUNTRIES = ['Аркадия', 'Борения'];

function decode(dataset: FixtureDataset): GeoDataset {
  return decodeGeoDataset(encodeGeoDataset(dataset));
}

function expectMalformed(buffer: ArrayBuffer, reason: RegExp): void {
  let caught: unknown;
  try {
    decodeGeoDataset(buffer);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(AppError);
  expect((caught as AppError).code).toBe('E_INTERNAL');
  expect(String((caught as AppError).details?.['reason'])).toMatch(reason);
}

/** Copies the buffer and applies `patch` to its bytes. */
function patched(buffer: ArrayBuffer, patch: (view: DataView) => void): ArrayBuffer {
  const copy = buffer.slice(0);
  patch(new DataView(copy));
  return copy;
}

describe('haversineKm', () => {
  it('returns the meridian arc length when only latitude differs', () => {
    expect(haversineKm(0, 0, 1, 0)).toBeCloseTo((Math.PI * EARTH_RADIUS_KM) / 180, 9);
  });

  it('returns 0 when the points coincide', () => {
    expect(haversineKm(41, 29, 41, 29)).toBe(0);
  });
});

describe('reverseGeocode (synthetic dataset)', () => {
  const single = decode({
    countries: COUNTRIES,
    cities: [{ name: 'Альфа', lat: 10, lon: 20, country: 0 }],
  });

  it('returns the city and its country when the city is within 50 km', () => {
    // prd 3.10
    const place = reverseGeocode(single, 10 + 30 * DEG_PER_KM, 20);

    expect(place).toEqual({ name: 'Альфа', country: 'Аркадия' });
    expect(placeSchema.safeParse(place).success).toBe(true);
  });

  it('returns the city when it lies just inside the 50 km limit', () => {
    // prd 3.10: "nearest city within 50 km" (inclusive)
    const lat = 10 + GEO_MAX_CITY_DISTANCE_KM * DEG_PER_KM * (1 - 1e-9);

    expect(reverseGeocode(single, lat, 20)).toEqual({ name: 'Альфа', country: 'Аркадия' });
  });

  it('returns country only when the city lies just beyond 50 km', () => {
    // prd 3.10: else country only
    const lat = 10 + GEO_MAX_CITY_DISTANCE_KM * DEG_PER_KM * (1 + 1e-9);

    expect(reverseGeocode(single, lat, 20)).toEqual({ name: null, country: 'Аркадия' });
  });

  it('returns country only when the nearest city is between 50 km and the fallback radius', () => {
    const place = reverseGeocode(single, 10, 20 + 2); // ≈ 219 km east

    expect(place).toEqual({ name: null, country: 'Аркадия' });
    expect(placeSchema.safeParse(place).success).toBe(true);
  });

  it('returns country only when the city lies just inside the fallback radius', () => {
    // prd 3.10: country only (GEO_COUNTRY_FALLBACK_KM, inclusive)
    const lat = 10 - GEO_COUNTRY_FALLBACK_KM * DEG_PER_KM * (1 - 1e-9);

    expect(reverseGeocode(single, lat, 20)).toEqual({ name: null, country: 'Аркадия' });
  });

  it('returns null when no city is within the fallback radius', () => {
    // prd 3.10: else null (open sea, empty cells)
    const lat = 10 - (GEO_COUNTRY_FALLBACK_KM + 1) * DEG_PER_KM;

    expect(reverseGeocode(single, lat, 20)).toBeNull();
  });

  it('returns null when the dataset has no cities', () => {
    expect(reverseGeocode(decode({ countries: [], cities: [] }), 0, 0)).toBeNull();
  });

  it('returns the name with a null country when the city has no country', () => {
    const data = decode({
      countries: [],
      cities: [{ name: 'Ничья', lat: 0, lon: 0, country: null }],
    });

    expect(reverseGeocode(data, 0.1, 0)).toEqual({ name: 'Ничья', country: null });
  });

  it('returns null beyond 50 km when the nearest city has no country', () => {
    const data = decode({
      countries: [],
      cities: [{ name: 'Ничья', lat: 0, lon: 0, country: null }],
    });

    expect(reverseGeocode(data, 1, 0)).toBeNull();
  });

  it('prefers a nearer city in a neighbouring cell over a farther one in the same cell', () => {
    const data = decode({
      countries: COUNTRIES,
      cities: [
        { name: 'Свой', lat: 10.9, lon: 20.5, country: 0 },
        { name: 'Сосед', lat: 11.05, lon: 20.5, country: 1 },
      ],
    });

    expect(reverseGeocode(data, 10.99, 20.5)).toEqual({ name: 'Сосед', country: 'Борения' });
  });

  it('picks the city listed first in the dataset when two cities are equidistant', () => {
    // prd 3.10 (tie rule: lower dataset index)
    const data = decode({
      countries: COUNTRIES,
      cities: [
        { name: 'Первый', lat: 10.5, lon: 20.25, country: 0 },
        { name: 'Второй', lat: 10.5, lon: 20.75, country: 1 },
      ],
    });

    expect(reverseGeocode(data, 10.5, 20.5)).toEqual({ name: 'Первый', country: 'Аркадия' });
  });

  it('picks the city of the lower cell when equidistant cities sit in different cells', () => {
    // prd 3.10 (tie rule: lower dataset index)
    const data = decode({
      countries: COUNTRIES,
      cities: [
        { name: 'Восток', lat: 0, lon: 0.1, country: 1 },
        { name: 'Запад', lat: 0, lon: -0.1, country: 0 },
      ],
    });

    expect(reverseGeocode(data, 0, 0)).toEqual({ name: 'Запад', country: 'Аркадия' });
  });

  it('picks the lower dataset index when equidistant cities sit on both sides of 180°', () => {
    // prd 3.10: the wrapped window visits column 359 before column 0; the tie rule still holds
    const data = decode({
      countries: COUNTRIES,
      cities: [
        { name: 'Восток', lat: 0, lon: 179.667, country: 1 },
        { name: 'Запад', lat: 0, lon: -179.667, country: 0 },
      ],
    });

    expect(data.cityName).toEqual(['Запад', 'Восток']); // the encoder orders by cell
    expect(reverseGeocode(data, 0, 180)).toEqual({ name: 'Запад', country: 'Аркадия' });
  });

  it('finds a city across the antimeridian when the point is on the other side', () => {
    // prd 3.10
    const data = decode({
      countries: COUNTRIES,
      cities: [{ name: 'Край', lat: -16.5, lon: 179.9, country: 0 }],
    });

    expect(reverseGeocode(data, -16.5, -179.9)).toEqual({ name: 'Край', country: 'Аркадия' });
  });

  it('treats longitude 180 and -180 as the same meridian', () => {
    // prd 3.10
    const data = decode({
      countries: COUNTRIES,
      cities: [{ name: 'Меридиан', lat: 0, lon: 180, country: 0 }],
    });

    expect(reverseGeocode(data, 0, -180)).toEqual({ name: 'Меридиан', country: 'Аркадия' });
    expect(reverseGeocode(data, 0, 179.99)).toEqual({ name: 'Меридиан', country: 'Аркадия' });
  });

  it('normalizes a longitude outside [-180, 180) when the point is given unwrapped', () => {
    expect(reverseGeocode(single, 10, 20 + 360)).toEqual({ name: 'Альфа', country: 'Аркадия' });
  });

  it('searches more than one cell of longitude when the latitude is high', () => {
    // At 80°N, 2.5° of longitude ≈ 48 km: the city is two cells away.
    const data = decode({
      countries: COUNTRIES,
      cities: [{ name: 'Север', lat: 80, lon: 10.2, country: 0 }],
    });

    expect(reverseGeocode(data, 80, 12.7)).toEqual({ name: 'Север', country: 'Аркадия' });
  });

  it('finds a city near the pole when the point is at latitude 90', () => {
    // prd 3.10
    const data = decode({
      countries: COUNTRIES,
      cities: [{ name: 'Полюс', lat: 89.8, lon: -120, country: 0 }],
    });

    expect(reverseGeocode(data, 90, 0)).toEqual({ name: 'Полюс', country: 'Аркадия' });
  });

  it('finds a city near the south pole when the point is at latitude -90', () => {
    // prd 3.10
    const data = decode({
      countries: COUNTRIES,
      cities: [{ name: 'Юг', lat: -89.8, lon: 60, country: 0 }],
    });

    expect(reverseGeocode(data, -90, 0)).toEqual({ name: 'Юг', country: 'Аркадия' });
  });

  it.each([
    [Number.NaN, 20],
    [10, Number.POSITIVE_INFINITY],
    [90.5, 20],
    [-90.5, 20],
    [10, Number.NaN],
  ])('returns null when the coordinate (%s, %s) is not a valid latitude/longitude', (lat, lon) => {
    expect(reverseGeocode(single, lat, lon)).toBeNull();
  });

  it('works with a cell size other than 1 degree', () => {
    const data = decode({
      cellDeg: 0.5,
      countries: COUNTRIES,
      cities: [
        { name: 'А', lat: 0.4, lon: 0.4, country: 0 },
        { name: 'Б', lat: 0.6, lon: 0.6, country: 1 },
      ],
    });

    expect(reverseGeocode(data, 0.56, 0.56)).toEqual({ name: 'Б', country: 'Борения' });
  });

  it('decodes multi-byte UTF-8 names when they contain Cyrillic, diacritics and astral symbols', () => {
    const data = decode({
      countries: ['Türkiye'],
      cities: [{ name: 'Şanlıurfa 🏙 Шанлыурфа', lat: 37.16, lon: 38.79, country: 0 }],
    });

    expect(reverseGeocode(data, 37.16, 38.79)).toEqual({
      name: 'Şanlıurfa 🏙 Шанлыурфа',
      country: 'Türkiye',
    });
  });
});

describe('decodeGeoDataset', () => {
  const valid = encodeGeoDataset({
    countries: COUNTRIES,
    cities: [{ name: 'Альфа', lat: 10, lon: 20, country: 1 }],
  });
  const view = new DataView(valid);
  const cellOffsetsAt = 32;
  const cellOffsetsBytes = (180 * 360 + 1) * 4;
  const latAt = cellOffsetsAt + cellOffsetsBytes;
  const lonAt = latAt + 4;
  const countryAt = latAt + 12; // lat, lon, name: one u32 each
  // Strings: "Аркадия" (14 B), "Борения" (14 B), "Альфа" (10 B) → offsets [0, 14, 28, 38].
  const stringsBytesAt = valid.byteLength - view.getUint32(24, true);
  const stringOffsetsAt = stringsBytesAt - 4 * 4;
  const countryNamesAt = stringOffsetsAt - 2 * 4;

  /** Writes `bytes` at the start of the string bytes (the first string, "Аркадия"). */
  const withLeadingStringBytes = (bytes: ReadonlyArray<number>): ArrayBuffer =>
    patched(valid, (v) => bytes.forEach((b, k) => v.setUint8(stringsBytesAt + k, b)));

  it('decodes the encoded dataset when the buffer is valid', () => {
    const cellOffsets = new Uint32Array(180 * 360 + 1);
    cellOffsets.fill(1, (10 + 90) * 360 + (20 + 180) + 1); // the city sits in cell 36200

    expect(decodeGeoDataset(valid)).toEqual({
      cellDeg: 1,
      rows: 180,
      cols: 360,
      cellOffsets,
      latDeg: new Float64Array([10]),
      lonDeg: new Float64Array([20]),
      cityName: ['Альфа'],
      cityCountry: ['Борения'],
    });
  });

  it('throws E_INTERNAL when the buffer is shorter than the header', () => {
    expectMalformed(new ArrayBuffer(10), /truncated header/);
  });

  it('throws E_INTERNAL when the magic is wrong', () => {
    expectMalformed(
      patched(valid, (v) => v.setUint8(0, 0x58)),
      /bad magic/,
    );
  });

  it('throws E_INTERNAL when the version is unsupported', () => {
    expectMalformed(
      patched(valid, (v) => v.setUint16(4, 2, true)),
      /unsupported version/,
    );
  });

  it.each([
    ['u16 at byte 6', (v: DataView) => v.setUint16(6, 1, true)],
    ['u32 at byte 28', (v: DataView) => v.setUint32(28, 1, true)],
  ])('throws E_INTERNAL when the reserved %s is not 0', (_field, patch) => {
    expectMalformed(patched(valid, patch), /reserved/);
  });

  it.each([700_000, 0])(
    'throws E_INTERNAL when the cell size %i µdeg does not divide the globe',
    (cellMicroDeg) => {
      expectMalformed(
        patched(valid, (v) => v.setUint32(8, cellMicroDeg, true)),
        /cell size/,
      );
    },
  );

  it('throws E_INTERNAL when the buffer is truncated', () => {
    expectMalformed(valid.slice(0, valid.byteLength - 3), /truncated/);
    expectMalformed(valid.slice(0, 40), /truncated cell offsets/);
  });

  it('throws E_INTERNAL when bytes follow the string section', () => {
    const longer = new Uint8Array(valid.byteLength + 4);
    longer.set(new Uint8Array(valid));

    expectMalformed(longer.buffer, /trailing bytes/);
  });

  it('throws E_INTERNAL when cell offsets decrease', () => {
    const bad = patched(valid, (v) => v.setUint32(cellOffsetsAt + 4 * 1000, 1, true));

    expectMalformed(bad, /cell offsets not monotonic/);
  });

  it('throws E_INTERNAL when cell offsets do not cover all cities', () => {
    const bad = patched(valid, (v) => v.setUint32(cellOffsetsAt + cellOffsetsBytes - 4, 2, true));

    expectMalformed(bad, /cell offsets do not cover/);
  });

  it('throws E_INTERNAL when a latitude is out of range', () => {
    expectMalformed(
      patched(valid, (v) => v.setInt32(latAt, 91_000_000, true)),
      /latitude/,
    );
  });

  it('throws E_INTERNAL when a longitude is out of range', () => {
    expectMalformed(
      patched(valid, (v) => v.setInt32(lonAt, 181_000_000, true)),
      /longitude/,
    );
  });

  it('throws E_INTERNAL when a city references a missing string', () => {
    expectMalformed(
      patched(valid, (v) => v.setUint32(latAt + 8, 99, true)),
      /city string/,
    );
  });

  it('throws E_INTERNAL when a city references a missing country', () => {
    expectMalformed(
      patched(valid, (v) => v.setUint16(countryAt, 7, true)),
      /country index/,
    );
  });

  it('throws E_INTERNAL when a string is not valid UTF-8', () => {
    expectMalformed(
      patched(valid, (v) => v.setUint8(stringsBytesAt, 0xff)),
      /UTF-8/,
    );
    expectMalformed(
      patched(valid, (v) => v.setUint8(stringsBytesAt + 1, 0x41)),
      /UTF-8/,
    );
  });

  it('throws E_INTERNAL when a string has a lead byte beyond U+10FFFF', () => {
    // F8 90 80 80 would otherwise decode to U+10000.
    expectMalformed(withLeadingStringBytes([0xf8, 0x90, 0x80, 0x80]), /UTF-8/);
  });

  it('throws E_INTERNAL when a string has an overlong two-byte lead', () => {
    expectMalformed(withLeadingStringBytes([0xc1, 0x81]), /UTF-8/);
  });

  it('throws E_INTERNAL when a string encodes a UTF-16 surrogate', () => {
    expectMalformed(withLeadingStringBytes([0xed, 0xa0, 0x80, 0x61, 0x62, 0x63]), /UTF-8/);
  });

  it('throws E_INTERNAL when a string encodes a code point above U+10FFFF', () => {
    expectMalformed(withLeadingStringBytes([0xf4, 0x90, 0x80, 0x80]), /UTF-8/);
  });

  it('throws E_INTERNAL when a string has an overlong three-byte sequence', () => {
    expectMalformed(withLeadingStringBytes([0xe0, 0x80, 0x80, 0x61, 0x62, 0x63]), /UTF-8/);
  });

  it('decodes the dataset when a valid three-byte sequence replaces the same bytes', () => {
    // Guard: the patches above replace whole characters, so only the branch under test can throw.
    expect(() =>
      decodeGeoDataset(withLeadingStringBytes([0xe2, 0x82, 0xac, 0x61, 0x62, 0x63])),
    ).not.toThrow();
  });

  it('throws E_INTERNAL when a multi-byte sequence is cut at the string end', () => {
    // Documents the defensive `i + length > end` check; the continuation-byte check also catches it.
    // String 0 ends at byte 13: the last "я" (D1 8F) loses its continuation byte.
    const bad = patched(valid, (v) => v.setUint32(stringOffsetsAt + 4, 13, true));

    expectMalformed(bad, /UTF-8/);
  });

  it('throws E_INTERNAL when string offsets decrease', () => {
    const bad = patched(valid, (v) => v.setUint32(stringOffsetsAt + 4, 30, true));

    expectMalformed(bad, /string offsets not monotonic/);
  });

  it('throws E_INTERNAL when string offsets do not cover the string bytes', () => {
    const bad = patched(valid, (v) => v.setUint32(stringOffsetsAt + 12, 37, true));

    expectMalformed(bad, /string offsets do not cover/);
  });

  it('throws E_INTERNAL when a country name is an empty string', () => {
    // Offsets [0, 0, 28, 38]: string 0 (country 0) becomes empty, string 1 stays valid UTF-8.
    const bad = patched(valid, (v) => v.setUint32(stringOffsetsAt + 4, 0, true));

    expectMalformed(bad, /country string/);
  });

  it('throws E_INTERNAL when a country references a missing string', () => {
    const bad = patched(valid, (v) => v.setUint32(countryNamesAt, 99, true));

    expectMalformed(bad, /country string/);
  });
});

/**
 * The shipped dataset (packages/assets/geo/cities.bin, built by tools/geo/build_geo.py).
 * Expected names depend on GeoNames content; rebuild-sensitive, but stable for major cities.
 */
describe('reverseGeocode (shipped GeoNames dataset)', () => {
  const t0 = performance.now();
  const buffer = readFileSync(`${import.meta.dirname}/../../assets/geo/cities.bin`);
  const data = decodeGeoDataset(
    buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
  );
  const decodeMs = performance.now() - t0;

  it('names Istanbul in Russian when the point is in the old city', () => {
    // prd 3.10, prd 2.3: Russian names when available
    expect(reverseGeocode(data, 41.0082, 28.9784)).toEqual({ name: 'Стамбул', country: 'Турция' });
  });

  it('names Tbilisi in Russian when the point is in the centre', () => {
    // prd 3.10, prd 2.3
    expect(reverseGeocode(data, 41.6941, 44.8337)).toEqual({ name: 'Тбилиси', country: 'Грузия' });
  });

  it('falls back to the GeoNames name when the city has no Russian name', () => {
    // prd 2.3: no Russian alternate name → the GeoNames name
    expect(reverseGeocode(data, -16.4332, 179.3645)).toEqual({ name: 'Labasa', country: 'Фиджи' });
  });

  it('returns null when the point is in the open Atlantic', () => {
    // prd 3.10: no city, no country → null
    expect(reverseGeocode(data, 30, -40)).toBeNull();
  });

  it('returns Fiji as country only when the point is on Taveuni across the antimeridian', () => {
    // prd 3.10
    // nearest city (Labasa, 179.36°E) is ≈ 85 km away on the other side of ±180°
    expect(reverseGeocode(data, -16.85, -179.97)).toEqual({ name: null, country: 'Фиджи' });
  });

  it('returns Russia as country only when the point is in Chukotka at 179.5°W', () => {
    // prd 3.10: nearest city (Anadyr, 177.5°E) ≈ 144 km away across ±180°
    expect(reverseGeocode(data, 65, -179.5)).toEqual({ name: null, country: 'Россия' });
  });

  it('names Tokyo, not the Shinjuku district, when the point is in Shinjuku', () => {
    // prd 3.10: city sections (PPLX) are excluded by tools/geo/build_geo.py
    expect(reverseGeocode(data, 35.69115, 139.70854)).toEqual({ name: 'Токио', country: 'Япония' });
  });

  it('contains no city sections when the dataset is built', () => {
    // prd 3.10: PPLX "Shinjuku" is not a city of its own
    expect(data.cityName).not.toContain('Shinjuku');
    expect(data.cityName).not.toContain('Синдзюку');
  });

  it('fits the size budget when the dataset file is shipped', () => {
    // Done-when of Task 6: dataset ≤ 3 MB gzipped (raw size is a stricter bound)
    expect(buffer.byteLength).toBeLessThanOrEqual(3 * 1024 * 1024);
  });

  it('looks up a point in at most 1 ms on average', () => {
    // Done-when of Task 6: lookup ≤ 1 ms per point (typically a few µs).
    const rng = mulberry32(6);
    const points = Array.from({ length: 20_000 }, () => [rng() * 140 - 60, rng() * 360 - 180]);
    let found = 0;

    const start = performance.now();
    for (const [lat = 0, lon = 0] of points) if (reverseGeocode(data, lat, lon) !== null) found++;
    const perPointMs = (performance.now() - start) / points.length;

    console.info(
      `geo: decode ${decodeMs.toFixed(1)} ms, lookup ${(perPointMs * 1000).toFixed(1)} µs/point, ` +
        `${found}/${points.length} placed`,
    );
    expect(perPointMs).toBeLessThan(1);
  });
});
