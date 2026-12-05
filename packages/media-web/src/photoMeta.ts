/**
 * Photo metadata via exifr (prd 3.1.5): DateTimeOriginal (+SubSec), OffsetTimeOriginal, GPS,
 * Make/Model, Orientation. exifr reads the file in chunks (`Blob.slice`), never whole.
 * A missing or unreadable EXIF block is not an error: the item falls back to `File.lastModified`
 * (prd 3.1.6). exifr 7.1.3 cannot read WebP at all (docs/spikes/images.md) → no metadata.
 */
import { type GeoPoint, parseExifDateTime, parseUtcOffsetMin } from '@trip-pack/core';

import { ensureExifrPatched, exifrParse } from './exifr';

/**
 * Tags picked from EXIF. exifr derives `latitude`/`longitude` from the raw GPS tags, so the raw
 * tags must be picked too (picking only `latitude` yields no GPS at all, Phase 0 finding).
 */
const EXIF_PICK = [
  'DateTimeOriginal',
  'SubSecTimeOriginal',
  'OffsetTimeOriginal',
  'Make',
  'Model',
  'Orientation',
  'GPSLatitude',
  'GPSLongitude',
  'GPSLatitudeRef',
  'GPSLongitudeRef',
];

/** Photo metadata relevant to ingest. */
export type PhotoMeta = {
  /** `DateTimeOriginal` as local wall-time ms, null when absent/invalid. */
  readonly wallMs: number | null;
  /** `OffsetTimeOriginal` in minutes east of UTC, null when absent/invalid. */
  readonly tzOffsetMin: number | null;
  readonly gps: GeoPoint | null;
  /** "Make Model", null without `Make` (prd 2.2, prd 3.3.1). */
  readonly device: string | null;
  /** EXIF orientation 1..8 (1 when absent). */
  readonly orientation: number;
};

/** Metadata of a photo without EXIF. */
export const EMPTY_PHOTO_META: PhotoMeta = Object.freeze({
  wallMs: null,
  tzOffsetMin: null,
  gps: null,
  device: null,
  orientation: 1,
});

function str(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.replace(/\0+$/, '').trim();
  return t === '' ? null : t;
}

/** EXIF GPS coordinate: `[deg, min, sec]` or decimal degrees, signed by the `N/S/E/W` ref. */
function coordinate(value: unknown, ref: unknown, negativeRef: 'S' | 'W'): number | null {
  let deg: number | null = null;
  if (typeof value === 'number') deg = value;
  else if (Array.isArray(value) && value.every((x) => typeof x === 'number')) {
    const [d = 0, m = 0, s = 0] = value;
    deg = d + m / 60 + s / 3600;
  }
  if (deg === null || !Number.isFinite(deg)) return null;
  return str(ref)?.toUpperCase() === negativeRef ? -Math.abs(deg) : deg;
}

/** Builds a GeoPoint from raw EXIF GPS tags; null when missing, out of range or (0, 0). */
export function gpsFromExif(tags: Readonly<Record<string, unknown>>): GeoPoint | null {
  const lat = coordinate(tags.GPSLatitude, tags.GPSLatitudeRef, 'S');
  const lon = coordinate(tags.GPSLongitude, tags.GPSLongitudeRef, 'W');
  if (lat === null || lon === null) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  if (lat === 0 && lon === 0) return null; // "null island": unset GPS written as zeros
  return { lat, lon };
}

/** "Make Model" without repeating the make ("Canon" + "Canon EOS R5" → "Canon EOS R5"). */
export function deviceName(make: unknown, model: unknown): string | null {
  const mk = str(make);
  if (mk === null) return null;
  const md = str(model);
  if (md === null) return mk;
  return md.toLowerCase().startsWith(mk.toLowerCase()) ? md : `${mk} ${md}`;
}

/** Maps exifr output (picked tags, raw values) to {@link PhotoMeta}. */
export function photoMetaFromTags(tags: Readonly<Record<string, unknown>>): PhotoMeta {
  const dto = str(tags.DateTimeOriginal);
  const subSec = tags.SubSecTimeOriginal;
  const offset = str(tags.OffsetTimeOriginal);
  const orientation = tags.Orientation;
  return {
    wallMs:
      dto === null
        ? null
        : parseExifDateTime(
            dto,
            // A numeric value has lost its leading zeros ("025" → 25), so only strings are used.
            str(subSec) ?? undefined,
          ),
    tzOffsetMin: offset === null ? null : parseUtcOffsetMin(offset),
    gps: gpsFromExif(tags),
    device: deviceName(tags.Make, tags.Model),
    orientation:
      typeof orientation === 'number' && orientation >= 1 && orientation <= 8 ? orientation : 1,
  };
}

/**
 * Reads photo metadata (prd 3.1.5). Never throws: unreadable EXIF yields
 * {@link EMPTY_PHOTO_META} (prd 3.1.6 falls back to `File.lastModified`).
 */
export async function readPhotoMeta(file: Blob): Promise<PhotoMeta> {
  ensureExifrPatched();
  try {
    const tags: unknown = await exifrParse(file, {
      pick: EXIF_PICK,
      translateValues: false,
      reviveValues: false,
      mergeOutput: true,
    });
    if (tags === null || typeof tags !== 'object') return EMPTY_PHOTO_META;
    return photoMetaFromTags(tags as Record<string, unknown>);
  } catch {
    return EMPTY_PHOTO_META;
  }
}
