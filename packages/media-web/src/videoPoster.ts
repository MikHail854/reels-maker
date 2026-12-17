/**
 * Video poster (prd 3.2.3, 3.25.2): the key frame at or before 10% of the duration, decoded via
 * WebCodecs (mediabunny `VideoSampleSink` over a streaming `BlobSource` — the video is never read
 * whole, prd 3.13), drawn upright (container rotation applied once) at ≤ the tier-1 long side.
 *
 * - Decoding starts at a key packet, so seeking to the key packet itself decodes one frame only
 *   (prd 3.25.2). No key packet ≤ 10% (or its lookup fails) → the exact 10% sample, then the
 *   first frame (the pre-3.25.2 behaviour).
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
import {
  ALL_FORMATS,
  BlobSource,
  EncodedPacketSink,
  Input,
  type InputVideoTrack,
  VideoSampleSink,
} from 'mediabunny';

import { HEVC_DECODER_SLOTS, type Semaphore, guard, throwIfAborted } from './async';
import { HEVC_DECODE_TIMEOUT_MS, POSTER_POSITION, TIER1_MAX_LONG_SIDE_PX } from './decodeConstants';
import type { VideoDecoderClass } from './hevcDecode';
import { context2d, downscaleFactor, scaledSize } from './orientation';

/** Options of {@link videoPoster}. */
export type VideoPosterOptions = {
  readonly stats?: PosterStats;
  readonly signal?: AbortSignal | undefined;
  /** Long side of the poster (default: tier-1 size, prd 3.2.1). */
  readonly longSidePx?: number | undefined;
  /** Duration from ingest (`MediaItem.durationSec`); computed from the container when absent. */
  readonly durationSec?: number | undefined;
  /** Per-attempt timeout. */
  readonly timeoutMs?: number | undefined;
  /** Optional shorter initial wait. The retry keeps the full decode budget. */
  readonly firstAttemptMs?: number;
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

/**
 * Timestamp (seconds) of the key packet at or before `atSec` (prd 3.25.2), so the decode of the
 * poster starts and ends at that packet. No key packet ≤ `atSec`, or a failed lookup → `atSec`
 * itself (the poster then falls back to the exact sample / the first frame, never fails here).
 */
export async function posterTimestamp(track: InputVideoTrack, atSec: number): Promise<number> {
  try {
    const key = await new EncodedPacketSink(track).getKeyPacket(atSec, { metadataOnly: true });
    return key && Number.isFinite(key.timestamp) ? key.timestamp : atSec;
  } catch {
    return atSec;
  }
}

/** Decodes the key frame at or before `timestampSec` and draws it upright at ≤ `longSidePx`. */
async function grab(
  track: InputVideoTrack,
  timestampSec: number,
  longSidePx: number,
): Promise<ImageBitmap> {
  const atSec = await posterTimestamp(track, timestampSec); // prd 3.25.2
  const sink = new VideoSampleSink(track);
  const sample =
    (await sink.getSample(atSec)) ?? (await sink.getSample(await track.getFirstTimestamp()));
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

/** Aggregate counters for one analysis run. No file or track identifiers. */
export type PosterStats = {
  hevc: number;
  unsupported: number;
  retries: number;
  timeouts: number;
  failed: number;
  maxDecodeMs: number;
};

async function posterTime(
  input: Input,
  track: InputVideoTrack,
  options: VideoPosterOptions,
): Promise<number> {
  const given = options.durationSec;
  const duration =
    given !== undefined && Number.isFinite(given) && given >= 0
      ? given
      : await input.computeDuration();
  const first = await track.getFirstTimestamp();
  return first + (Number.isFinite(duration) ? Math.max(0, duration) : 0) * POSTER_POSITION;
}

/** Both attempts target the same 10% key frame. Only a failed attempt needs a fresh input. */
async function readPoster(file: Blob, options: VideoPosterOptions): Promise<ImageBitmap | null> {
  const stats = options.stats;
  let atSec = 0;
  for (let i = 0; i < POSTER_ATTEMPTS; i++) {
    throwIfAborted(options.signal);
    if (i > 0 && stats) stats.retries++;
    const { input, track } = await openTrack(file);
    let release: (() => void) | undefined;
    try {
      if (i === 0) {
        if (!(await isSupported(track, options.Decoder))) {
          if (stats) stats.unsupported++;
          return null;
        }
        atSec = await posterTime(input, track, options);
        if (stats && track.codec === 'hevc') stats.hevc++;
      }
      if (track.codec === 'hevc')
        release = await (options.slots ?? HEVC_DECODER_SLOTS).acquire(options.signal);
      throwIfAborted(options.signal);
      const start = performance.now();
      const timeout = options.timeoutMs ?? HEVC_DECODE_TIMEOUT_MS;
      const firstBudget = options.firstAttemptMs ?? timeout;
      try {
        return await guard(grab(track, atSec, options.longSidePx ?? TIER1_MAX_LONG_SIDE_PX), {
          signal: options.signal,
          timeoutMs: i === 0 ? Math.min(firstBudget, timeout) : timeout,
          disposeLate: (bitmap) => bitmap.close(),
        });
      } catch (error) {
        if (isAppError(error)) {
          if (error.code === 'E_CANCELLED' || error.code === 'E_OUT_OF_MEMORY') throw error;
          if (stats && error.details?.reason === 'timeout') stats.timeouts++;
        }
        if (i + 1 === POSTER_ATTEMPTS) throw error;
      } finally {
        if (stats) stats.maxDecodeMs = Math.max(stats.maxDecodeMs, performance.now() - start);
      }
    } finally {
      try {
        input.dispose();
      } finally {
        release?.();
      }
    }
  }
  throw decodeFailed('Poster decode failed');
}

/** Key frame at or before 10% of the duration (prd 3.25.2), or null for an unsupported codec. */
export async function videoPoster(
  file: Blob,
  options: VideoPosterOptions = {},
): Promise<ImageBitmap | null> {
  try {
    return await readPoster(file, options);
  } catch (error) {
    if (options.stats && !(isAppError(error) && error.code === 'E_CANCELLED'))
      options.stats.failed++;
    if (isAppError(error)) throw error;
    throw decodeFailed('Poster decode failed', error);
  }
}
