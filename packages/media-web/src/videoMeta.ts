/**
 * Video metadata via mediabunny (prd 3.1.5): creation time, location atom, rotation, duration,
 * codec. `BlobSource` streams the file with `Blob.slice` — the video is never read whole
 * (prd 3.13, reels-conventions §4).
 */
import {
  AppError,
  type GeoPoint,
  isPlausibleCaptureTime,
  parseIsoWithOffset,
} from '@trip-pack/core';
import { guard } from './async';
import { VIDEO_META_TIMEOUT_MS } from './decodeConstants';
import { ALL_FORMATS, BlobSource, Input, type MetadataTags } from 'mediabunny';

/** Raw QuickTime/MP4 keys that carry an ISO 6709 location, in priority order. */
const LOCATION_KEYS = ['com.apple.quicktime.location.ISO6709', '©xyz', 'location'];
/** Raw keys of the camera make/model (Apple `mdta` keys, Android keys, QuickTime udta). */
const MAKE_KEYS = ['com.apple.quicktime.make', 'com.android.manufacturer', '©mak'];
const MODEL_KEYS = ['com.apple.quicktime.model', 'com.android.model', '©mod'];
/** Apple local creation date with offset, e.g. `2026-07-14T18:30:00+0200`. */
const APPLE_CREATION_DATE_KEY = 'com.apple.quicktime.creationdate';

/** Video metadata relevant to ingest. */
export type VideoMeta = {
  /** Container creation instant (epoch ms UTC), null when absent/implausible. */
  readonly createdAt: number | null;
  /** UTC offset from Apple `creationdate`, null when unknown. */
  readonly tzOffsetMin: number | null;
  readonly gps: GeoPoint | null;
  readonly device: string | null;
  /** Width/height after the container rotation (prd 2.2). */
  readonly widthPx: number;
  readonly heightPx: number;
  /** Clockwise rotation from the track matrix: 0/90/180/270. */
  readonly rotationDeg: number;
  readonly durationSec: number;
  /** mediabunny codec id (`avc`, `hevc`, …), null when unknown. */
  readonly codec: string | null;
};

type RawValue = NonNullable<MetadataTags['raw']>[string];

function rawText(value: RawValue | undefined): string | null {
  let v: unknown = value;
  if (Array.isArray(v)) v = v[0];
  if (typeof v === 'string') return v.trim() || null;
  if (v instanceof Uint8Array)
    return new TextDecoder().decode(v).replace(/\0+$/, '').trim() || null;
  return null;
}

function firstRaw(raw: MetadataTags['raw'], keys: ReadonlyArray<string>): string | null {
  for (const k of keys) {
    const t = rawText(raw?.[k]);
    if (t !== null) return t;
  }
  return null;
}

/**
 * One ISO 6709 component: `int` digits are DD/DDD, DDMM/DDDMM or DDMMSS/DDDMMSS
 * (`degDigits` = 2 for latitude, 3 for longitude); the fraction belongs to the last unit.
 * Fewer digits than DD/DDD are read as plain degrees.
 */
function iso6709Component(
  sign: string,
  int: string,
  frac: string,
  degDigits: number,
): number | null {
  const f = frac === '' ? 0 : Number(`0${frac}`);
  const d = Number(int.slice(0, degDigits));
  let value: number;
  // Fewer integer digits than DD/DDD: plain degrees (some Android writers drop zero padding).
  if (int.length <= degDigits) value = Number(int) + f;
  else if (int.length === degDigits + 2) {
    const m = Number(int.slice(degDigits)) + f;
    if (m >= 60) return null;
    value = d + m / 60;
  } else if (int.length === degDigits + 4) {
    const m = Number(int.slice(degDigits, degDigits + 2));
    const s = Number(int.slice(degDigits + 2)) + f;
    if (m >= 60 || s >= 60) return null;
    value = d + m / 60 + s / 3600;
  } else return null;
  return sign === '-' ? -value : value;
}

/**
 * Parses an ISO 6709 point (`±DD.D±DDD.D`, `±DDMM.M±DDDMM.M`, `±DDMMSS.S±DDDMMSS.S`, optional
 * altitude and trailing `/`; unpadded degrees such as `+41.40+2.17` accepted) into lat/lon. Null when malformed, out of range or (0, 0).
 */
export function parseIso6709(text: string): GeoPoint | null {
  const m = /^\s*([+-])(\d+)(\.\d+)?([+-])(\d+)(\.\d+)?/.exec(text);
  if (!m) return null;
  const lat = iso6709Component(m[1] ?? '+', m[2] ?? '', m[3] ?? '', 2);
  const lon = iso6709Component(m[4] ?? '+', m[5] ?? '', m[6] ?? '', 3);
  if (lat === null || lon === null) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return null;
  return { lat, lon };
}

function deviceFromRaw(raw: MetadataTags['raw']): string | null {
  const make = firstRaw(raw, MAKE_KEYS);
  if (make === null) return null;
  const model = firstRaw(raw, MODEL_KEYS);
  if (model === null) return make;
  return model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`;
}

function captureFromTags(tags: MetadataTags): {
  createdAt: number | null;
  tzOffsetMin: number | null;
} {
  const apple = parseIsoWithOffset(firstRaw(tags.raw, [APPLE_CREATION_DATE_KEY]) ?? '');
  const mvhd = tags.creationTime?.getTime();
  // The Apple key is the canonical capture time (it survives edits/exports that rewrite mvhd)
  // and carries the offset; mvhd is the fallback.
  if (apple && isPlausibleCaptureTime(apple.epochMs)) {
    return { createdAt: apple.epochMs, tzOffsetMin: apple.offsetMin };
  }
  const createdAt = mvhd !== undefined && isPlausibleCaptureTime(mvhd) ? mvhd : null;
  return { createdAt, tzOffsetMin: null };
}

/**
 * Reads video metadata (prd 3.1.5) by streaming the container.
 *
 * @throws AppError `E_DECODE_FAILED` when the container cannot be parsed, has no video track or
 *   takes longer than {@link VIDEO_META_TIMEOUT_MS}
 */
export async function readVideoMeta(file: Blob): Promise<VideoMeta> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  // One stuck container never blocks the trip (prd 3.26.3); `input` is disposed on timeout too.
  return guard(metaOf(input), {
    timeoutMs: VIDEO_META_TIMEOUT_MS,
    onGiveUp: () => input.dispose(),
  });
}

async function metaOf(input: Input): Promise<VideoMeta> {
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new AppError('E_DECODE_FAILED', 'Video has no video track');
    // Unreadable tags are not fatal: the item falls back to File.lastModified (prd 3.1.6).
    const [tags, widthPx, heightPx, rotationDeg, durationSec, codec] = await Promise.all([
      input.getMetadataTags().catch((): MetadataTags => ({})),
      track.getDisplayWidth(),
      track.getDisplayHeight(),
      track.getRotation(),
      input.computeDuration(),
      track.getCodec(),
    ]);
    const { createdAt, tzOffsetMin } = captureFromTags(tags);
    const location = firstRaw(tags.raw, LOCATION_KEYS);
    return {
      createdAt,
      tzOffsetMin,
      gps: location === null ? null : parseIso6709(location),
      device: deviceFromRaw(tags.raw),
      widthPx,
      heightPx,
      rotationDeg,
      durationSec,
      codec,
    };
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError('E_DECODE_FAILED', 'Video container could not be read', { cause: e });
  } finally {
    input.dispose();
  }
}
