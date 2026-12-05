/**
 * WebCodecs HEVC decode of HEIF coded items (prd 3.2.4, planning §3): each HEIF `hvc1` item (a grid
 * tile or a thumbnail) is an independent IDR picture in length-prefixed NAL format, i.e. exactly
 * an MP4 `hvc1` key sample with `description = hvcC`. Never UA sniffing: support is decided by
 * `VideoDecoder.isConfigSupported` (a rejection counts as "unsupported").
 *
 * Every `VideoFrame` is closed right after `onFrame` returns; the decoder is closed on success,
 * error, abort (`E_CANCELLED`) and timeout (`E_DECODE_FAILED`).
 */
import { AppError, isAppError } from '@trip-pack/core';

import { asError, guard, throwIfAborted } from './async';
import { HEVC_DECODE_TIMEOUT_MS, MAX_DECODE_QUEUE } from './decodeConstants';

/** The `VideoDecoder` constructor (injectable for tests). */
export type VideoDecoderClass = typeof VideoDecoder;

/** RFC 6381 codec string from an HEVCDecoderConfigurationRecord, e.g. `hvc1.1.6.L93.B0`. */
export function hevcCodecString(hvcC: Uint8Array): string {
  const b1 = hvcC[1] ?? 0;
  const space = ['', 'A', 'B', 'C'][(b1 >> 6) & 3] ?? '';
  const tier = (b1 >> 5) & 1 ? 'H' : 'L';
  const profile = b1 & 0x1f;
  let compat = 0;
  for (let i = 0; i < 4; i++) compat = ((compat << 8) | (hvcC[2 + i] ?? 0)) >>> 0;
  let reversed = 0;
  for (let i = 0; i < 32; i++) reversed = ((reversed << 1) | ((compat >>> i) & 1)) >>> 0;
  const constraints = [...hvcC.slice(6, 12)];
  while (constraints.length > 1 && constraints[constraints.length - 1] === 0) constraints.pop();
  const level = hvcC[12] ?? 0;
  return [
    'hvc1',
    `${space}${String(profile)}`,
    reversed.toString(16).toUpperCase(),
    `${tier}${String(level)}`,
    ...constraints.map((c) => c.toString(16).toUpperCase()),
  ].join('.');
}

/**
 * A supported decoder config for the record, or null. iPhone items are Main Still Picture; some
 * decoders only advertise Main, so a Main codec string (same `hvcC`) is tried second.
 */
export async function supportedHevcConfig(
  hvcC: Uint8Array<ArrayBuffer>,
  codedWidth: number,
  codedHeight: number,
  Decoder: VideoDecoderClass = VideoDecoder,
): Promise<VideoDecoderConfig | null> {
  if (typeof Decoder !== 'function') return null;
  const level = hvcC[12] ?? 93;
  for (const codec of [hevcCodecString(hvcC), `hvc1.1.6.L${String(level)}.B0`]) {
    const config: VideoDecoderConfig = { codec, description: hvcC, codedWidth, codedHeight };
    const result = await Decoder.isConfigSupported(config).catch(() => ({ supported: false }));
    if (result.supported === true) return config;
  }
  return null;
}

/** Options of {@link decodeKeyChunks}. */
export type DecodeChunksOptions = {
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
  readonly Decoder?: VideoDecoderClass | undefined;
};

function decodeFailed(message: string, cause?: unknown): AppError {
  return new AppError('E_DECODE_FAILED', message, cause === undefined ? {} : { cause });
}

/**
 * Decodes `chunks` (independent key pictures) in order with one decoder; `onFrame` receives each
 * frame with its chunk index and must not keep it (the frame is closed afterwards).
 *
 * @throws AppError `E_CANCELLED` on abort, `E_DECODE_FAILED` on decoder error or timeout
 */
export async function decodeKeyChunks(
  chunks: ReadonlyArray<Uint8Array<ArrayBuffer>>,
  config: VideoDecoderConfig,
  onFrame: (frame: VideoFrame, index: number) => void,
  options: DecodeChunksOptions = {},
): Promise<void> {
  throwIfAborted(options.signal);
  const Decoder = options.Decoder ?? VideoDecoder;
  const state: { failure: unknown; done: boolean; wake: (() => void) | null } = {
    failure: null,
    done: false,
    wake: null,
  };
  /** Wakes a backpressure wait (on dequeue, error or close). */
  const wake = (): void => {
    const w = state.wake;
    state.wake = null;
    w?.();
  };
  const decoder = new Decoder({
    output: (frame) => {
      try {
        if (!state.done && state.failure === null) onFrame(frame, frame.timestamp);
      } catch (e) {
        state.failure ??= e;
      } finally {
        frame.close();
      }
    },
    error: (e) => {
      state.failure ??= e;
      wake(); // an errored decoder never dequeues again
    },
  });
  const close = (): void => {
    state.done = true;
    if (decoder.state !== 'closed') decoder.close();
    wake();
  };
  const stopped = (): boolean => state.failure !== null || state.done || decoder.state === 'closed';
  const run = async (): Promise<void> => {
    decoder.configure(config);
    for (const [i, data] of chunks.entries()) {
      if (stopped()) break;
      while (decoder.decodeQueueSize > MAX_DECODE_QUEUE && !stopped()) {
        await new Promise<void>((resolve) => {
          state.wake = resolve;
          decoder.addEventListener('dequeue', wake, { once: true });
        });
      }
      if (stopped()) break;
      decoder.decode(new EncodedVideoChunk({ type: 'key', timestamp: i, data }));
    }
    if (state.failure !== null) throw asError(state.failure);
    await decoder.flush();
    if (state.failure !== null) throw asError(state.failure);
  };
  try {
    await guard(run(), {
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? HEVC_DECODE_TIMEOUT_MS,
      onGiveUp: close,
    });
  } catch (e) {
    if (isAppError(e)) throw e;
    throw decodeFailed('HEVC decode failed', e);
  } finally {
    close();
  }
}
