/**
 * Video poster (prd 3.2.3): the frame at 10% of the duration, decoded via WebCodecs (mediabunny
 * `VideoSampleSink` over a streaming `BlobSource` — the video is never read whole, prd 3.13), drawn
 * upright (container rotation applied once) at ≤ the tier-1 long side.
 *
 * - Codec unsupported (`VideoDecoder.isConfigSupported` false or rejecting, or no decoder config)
 *   → `null`: the video still takes part in chapters by time/GPS (prd 3.2.3).
 * - HEVC posters share the HEVC decoder slots with HEIC tiles (≤ 2 per thread, planning §3).
 * - A failed decode (or a timeout) is retried once (hardware decoder contention, T2); a second
 *   failure is `E_DECODE_FAILED`. Abort → `E_CANCELLED`, decoder resources released.
 *
 * Ownership: the caller owns (and must close) the returned bitmap.
 */
import { AppError, isAppError } from '@trip-pack/core';
import { ALL_FORMATS, BlobSource, Input, type InputVideoTrack, VideoSampleSink } from 'mediabunny';

import { HEVC_DECODER_SLOTS, type Semaphore, guard, throwIfAborted } from './async';
import { HEVC_DECODE_TIMEOUT_MS, POSTER_POSITION, TIER1_MAX_LONG_SIDE_PX } from './decodeConstants';
import type { VideoDecoderClass } from './hevcDecode';
import { context2d, downscaleFactor, scaledSize } from './orientation';

/** Options of {@link videoPoster}. */
export type VideoPosterOptions = {
  readonly signal?: AbortSignal | undefined;
  /** Long side of the poster (default: tier-1 size, prd 3.2.1). */
  readonly longSidePx?: number | undefined;
  /** Duration from ingest (`MediaItem.durationSec`); computed from the container when absent. */
  readonly durationSec?: number | undefined;
  /** Per-attempt timeout. */
  readonly timeoutMs?: number | undefined;
  /** HEVC decoder slots shared with HEIC tiles. */
  readonly slots?: Semaphore | undefined;
  /** Injectable `VideoDecoder` used for `isConfigSupported` (tests). */
  readonly Decoder?: VideoDecoderClass | undefined;
};

/** Attempts per poster: the first try + one retry (T2: HEVC contention failures). */
const POSTER_ATTEMPTS = 2;

function decodeFailed(message: string, cause?: unknown): AppError {
  return new AppError('E_DECODE_FAILED', message, cause === undefined ? {} : { cause });
}

async function isSupported(
  track: InputVideoTrack,
  Decoder: VideoDecoderClass | undefined,
): Promise<boolean> {
  const D = Decoder ?? globalThis.VideoDecoder;
  if (typeof D !== 'function') return false;
  const config = await track.getDecoderConfig().catch(() => null);
  if (!config) return false;
  const result = await D.isConfigSupported(config).catch(() => ({ supported: false }));
  return result.supported === true;
}

/** Decodes the sample at `timestampSec` and draws it upright at ≤ `longSidePx`. */
async function grab(
  track: InputVideoTrack,
  timestampSec: number,
  longSidePx: number,
): Promise<ImageBitmap> {
  const sink = new VideoSampleSink(track);
  const sample =
    (await sink.getSample(timestampSec)) ?? (await sink.getSample(await track.getFirstTimestamp()));
  if (!sample) throw decodeFailed('Video has no decodable frame');
  try {
    // displayWidth/Height are after rotation; drawWithFit applies the rotation once (T2).
    const w = sample.displayWidth;
    const h = sample.displayHeight;
    const size = scaledSize(w, h, downscaleFactor(w, h, longSidePx));
    const canvas = new OffscreenCanvas(size.widthPx, size.heightPx);
    sample.drawWithFit(context2d(canvas), { fit: 'fill' });
    return canvas.transferToImageBitmap();
  } finally {
    sample.close();
  }
}

/** Opens a fresh mediabunny Input over the file and its primary video track. */
async function openTrack(file: Blob): Promise<{ input: Input; track: InputVideoTrack }> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack().catch((e: unknown) => {
      throw decodeFailed('Video container could not be read', e);
    });
    if (!track) throw decodeFailed('Video has no video track');
    return { input, track };
  } catch (e) {
    input.dispose();
    throw e;
  }
}

/** What the first pass learns about the clip. */
type Probe = { readonly supported: boolean; readonly hevc: boolean; readonly atSec: number };

async function probe(file: Blob, options: VideoPosterOptions): Promise<Probe> {
  const { input, track } = await openTrack(file);
  try {
    if (!(await isSupported(track, options.Decoder)))
      return { supported: false, hevc: false, atSec: 0 };
    const given = options.durationSec;
    const durationSec =
      given !== undefined && Number.isFinite(given) && given >= 0
        ? given
        : await input.computeDuration();
    const first = await track.getFirstTimestamp();
    // prd 3.2.3: frame at 10% of the duration
    const atSec =
      first + (Number.isFinite(durationSec) ? Math.max(0, durationSec) : 0) * POSTER_POSITION;
    return { supported: true, hevc: track.codec === 'hevc', atSec };
  } finally {
    input.dispose();
  }
}

/** One attempt on a fresh Input (a failed decoder/demuxer state is never reused). */
async function attempt(
  file: Blob,
  atSec: number,
  options: VideoPosterOptions,
): Promise<ImageBitmap> {
  const { input, track } = await openTrack(file);
  try {
    return await guard(grab(track, atSec, options.longSidePx ?? TIER1_MAX_LONG_SIDE_PX), {
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? HEVC_DECODE_TIMEOUT_MS,
      disposeLate: (bitmap) => bitmap.close(),
    });
  } finally {
    input.dispose();
  }
}

async function posterWithRetry(
  file: Blob,
  atSec: number,
  options: VideoPosterOptions,
): Promise<ImageBitmap> {
  let lastError: unknown = null;
  for (let i = 0; i < POSTER_ATTEMPTS; i++) {
    throwIfAborted(options.signal);
    try {
      return await attempt(file, atSec, options);
    } catch (e) {
      if (isAppError(e) && (e.code === 'E_CANCELLED' || e.code === 'E_OUT_OF_MEMORY')) throw e;
      lastError = e;
    }
  }
  throw isAppError(lastError) ? lastError : decodeFailed('Poster decode failed', lastError);
}

/**
 * Poster frame of a video at 10% of its duration (prd 3.2.3); null when the codec is unsupported.
 *
 * @throws AppError `E_DECODE_FAILED` (unreadable container, no video track, decode failed twice),
 *   `E_OUT_OF_MEMORY`, `E_CANCELLED`
 */
export async function videoPoster(
  file: Blob,
  options: VideoPosterOptions = {},
): Promise<ImageBitmap | null> {
  throwIfAborted(options.signal);
  let release: (() => void) | null = null;
  try {
    const clip = await probe(file, options);
    if (!clip.supported) return null; // prd 3.2.3
    if (clip.hevc) release = await (options.slots ?? HEVC_DECODER_SLOTS).acquire(options.signal);
    return await posterWithRetry(file, clip.atSec, options);
  } catch (e) {
    if (isAppError(e)) throw e;
    throw decodeFailed('Poster decode failed', e);
  } finally {
    release?.();
  }
}
