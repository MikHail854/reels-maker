/**
 * prd 3.1.5 video metadata via mediabunny (streaming BlobSource — never reads the whole file,
 * prd 3.13) + prd 3.2.3 poster frame at 10% of duration via WebCodecs (mediabunny VideoSampleSink).
 */
import {
  ALL_FORMATS,
  BlobSource,
  Input,
  type InputVideoTrack,
  type MetadataTags,
  VideoSampleSink,
} from 'mediabunny';
import { errorCategory } from './stats';
import type { Facts, FileResult } from './types';

const POSTER_POSITION = 0.1; // prd 3.2.3
const POSTER_SHORT_SIDE_PX = 256;

/** Which location atom (if any) carries GPS. Returns the atom family, never the coordinates. */
function locationSource(raw: MetadataTags['raw']): string {
  if (!raw) return 'none';
  const keys = Object.entries(raw)
    .filter(([, v]) => v !== null)
    .map(([k]) => k);
  // Apple writes several location keys (ISO6709 + accuracy); report the coordinate-bearing one.
  if (keys.some((k) => k.toLowerCase().includes('location.iso6709'))) return 'keys-iso6709';
  if (keys.some((k) => k === '©xyz' || k.endsWith('xyz'))) return 'udta-xyz';
  const other = keys.find((k) => k.toLowerCase().includes('location'));
  return other ? `other:${other.slice(0, 40)}` : 'none';
}

/** ISO 6709 `±DD.DDDD±DDD.DDDD…/` → whether it holds a valid lat/lon (values never leave the worker). */
function parsesToLatLon(value: unknown): boolean {
  const text =
    typeof value === 'string'
      ? value
      : value instanceof Uint8Array
        ? new TextDecoder().decode(value)
        : Array.isArray(value) && typeof value[0] === 'string'
          ? value[0]
          : '';
  const m = /([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/.exec(text);
  if (!m) return false;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  return (
    Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
  );
}

/** True when any location atom parses to a valid coordinate pair. */
function locationParsed(raw: MetadataTags['raw']): boolean | null {
  if (!raw) return null;
  const entries = Object.entries(raw).filter(
    ([k, v]) => v !== null && (k.toLowerCase().includes('location') || k.endsWith('xyz')),
  );
  if (entries.length === 0) return null;
  return entries.some(([, v]) => parsesToLatLon(v));
}

function validDate(d: Date | null | undefined): boolean {
  return d instanceof Date && !Number.isNaN(d.getTime()) && d.getUTCFullYear() > 1971;
}

async function metaFacts(
  input: Input<BlobSource>,
  track: InputVideoTrack,
): Promise<{ facts: Facts; durationSec: number; supported: boolean }> {
  const durationSec = await input.computeDuration();
  const tags = await input.getMetadataTags();
  const config = await track.getDecoderConfig();
  const supported = config
    ? ((await VideoDecoder.isConfigSupported(config)).supported ?? false)
    : false;
  const hdr = await track.hasHighDynamicRange().catch(() => null);
  const format = await input.getFormat();
  return {
    durationSec,
    supported,
    facts: {
      container: format.name,
      codec: track.codec ?? 'unknown',
      codecString: config?.codec.slice(0, 24) ?? null,
      rotationDeg: String(track.rotation),
      durationSec,
      displayLongSidePx: Math.max(track.displayWidth, track.displayHeight),
      hasCreationTime: validDate(tags.creationTime) || validDate(tags.date),
      locationSource: locationSource(tags.raw),
      locationParsesToLatLon: locationParsed(tags.raw),
      hdr,
      decoderConfigSupported: supported,
    },
  };
}

async function poster(track: InputVideoTrack, durationSec: number): Promise<Facts> {
  const t0 = performance.now();
  const sink = new VideoSampleSink(track);
  const first = await track.getFirstTimestamp();
  const sample = await sink.getSample(first + durationSec * POSTER_POSITION);
  if (!sample) return { posterOk: false, posterMs: null, posterError: 'no-sample' };
  try {
    // displayWidth/Height are after rotation; drawWithFit applies the sample's rotation once.
    const scale = POSTER_SHORT_SIDE_PX / Math.min(sample.displayWidth, sample.displayHeight);
    const canvas = new OffscreenCanvas(
      Math.round(sample.displayWidth * scale),
      Math.round(sample.displayHeight * scale),
    );
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('2d context unavailable');
    sample.drawWithFit(ctx, { fit: 'fill' });
    ctx.getImageData(0, 0, canvas.width, canvas.height);
    return {
      posterOk: true,
      posterMs: performance.now() - t0,
      posterPortrait: canvas.height > canvas.width,
      posterColorTransfer: sample.colorSpace.transfer ?? 'unknown',
    };
  } finally {
    sample.close();
  }
}

export async function benchVideo(file: File, kind: string): Promise<FileResult> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  let group = kind;
  try {
    const t0 = performance.now();
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('no video track');
    group = `${kind}/${track.codec ?? 'unknown'}`;
    const meta = await metaFacts(input, track);
    const metaMs = performance.now() - t0;
    let posterFacts: Facts = { posterOk: false, posterMs: null, posterError: 'unsupported-codec' }; // prd 3.2.3 → null
    if (meta.supported) {
      posterFacts = await poster(track, meta.durationSec).catch((e: unknown) => ({
        posterOk: false,
        posterMs: null,
        posterError: errorCategory(e, file.name),
      }));
    }
    return {
      ok: true,
      ms: metaMs,
      bytes: file.size,
      group,
      facts: { ...meta.facts, metaMs, ...posterFacts },
    };
  } catch (e) {
    return {
      ok: false,
      ms: 0,
      bytes: file.size,
      group,
      error: errorCategory(e, file.name),
      facts: {},
    };
  } finally {
    input.dispose();
  }
}
