import { AppError } from '@trip-pack/core';
import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  CanvasSource,
  EncodedPacketSink,
  Input,
  Mp4OutputFormat,
  Output,
  QUALITY_LOW,
  VideoSampleSink,
} from 'mediabunny';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { posterTimestamp, videoPoster } from '../src/videoPoster';
import { fakeVideoDecoder } from './fixtures/fakes';
import { makeVideo } from './fixtures/media';
import { pixelsOf } from './fixtures/pixels';

function codeOf(e: unknown): string | null {
  return e instanceof AppError ? e.code : null;
}

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * 3 s H.264 clip at 10 fps (red = index × 40, clamped) with key frames only at the given frame
 * indices (frame 0 is always key). 10% of the duration = 0.3 s = frame 3.
 */
async function makeKeyedVideo(keyFrames: ReadonlyArray<number>): Promise<Blob> {
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
    target: new BufferTarget(),
  });
  const canvas = new OffscreenCanvas(64, 32);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  const source = new CanvasSource(canvas, {
    codec: 'avc',
    bitrate: QUALITY_LOW,
    keyFrameInterval: 60,
  });
  output.addVideoTrack(source, { frameRate: 10 });
  await output.start();
  for (let i = 0; i < 30; i++) {
    ctx.fillStyle = `rgb(${String(Math.min(255, i * 40))}, 80, 120)`;
    ctx.fillRect(0, 0, 64, 32);
    await source.add(i / 10, 1 / 10, { keyFrame: i === 0 || keyFrames.includes(i) });
  }
  await output.finalize();
  const buffer = output.target.buffer;
  if (!buffer) throw new Error('mux produced no buffer');
  return new Blob([buffer], { type: 'video/mp4' });
}

async function withTrack<T>(
  clip: Blob,
  use: (track: NonNullable<Awaited<ReturnType<Input['getPrimaryVideoTrack']>>>) => Promise<T>,
): Promise<T> {
  const input = new Input({ source: new BlobSource(clip), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('no video track');
    return await use(track);
  } finally {
    input.dispose();
  }
}

/** Spies on decoded sample timestamps (seconds) of `VideoSampleSink.getSample`. */
function spyDecodedTimestamps(): number[] {
  const decoded: number[] = [];
  // eslint-disable-next-line @typescript-eslint/unbound-method -- re-bound with .apply(this)
  const real = VideoSampleSink.prototype.getSample;
  vi.spyOn(VideoSampleSink.prototype, 'getSample').mockImplementation(async function (
    this: VideoSampleSink,
    ...args: Parameters<typeof real>
  ) {
    const sample = await real.apply(this, args);
    if (sample) decoded.push(sample.timestamp);
    return sample;
  });
  return decoded;
}

/** Red channel at the centre of a bitmap (frames of `makeVideo` have red = index × 40). */
function centreRed(bitmap: ImageBitmap): number {
  const img = pixelsOf(bitmap);
  const i = (Math.floor(img.height / 2) * img.width + Math.floor(img.width / 2)) * 4;
  return img.data[i] ?? -1;
}

describe('videoPoster', () => {
  it('takes the key frame at or before 10% of the duration', async () => {
    // prd 3.25.2: keys at frames 0 and 2; 10% of 3 s = 0.3 s (frame 3, not key) → frame 2 (red 80)
    const clip = await makeKeyedVideo([2]);
    const decoded = spyDecodedTimestamps();

    const opened = vi.spyOn(Input.prototype, 'getPrimaryVideoTrack');
    const poster = await videoPoster(clip);

    expect(opened).toHaveBeenCalledOnce();
    expect(decoded).toEqual([0.2]);
    expect(poster && [poster.width, poster.height]).toEqual([64, 32]);
    expect(poster && Math.abs(centreRed(poster) - 80)).toBeLessThan(16);
    poster?.close();
  });

  it('takes the key frame exactly at 10% when there is one', async () => {
    // prd 3.25.2: key frame at 0.3 s = 10% of 3 s → frame 3 (red 120)
    const clip = await makeKeyedVideo([2, 3]);

    const poster = await videoPoster(clip);

    expect(poster && Math.abs(centreRed(poster) - 120)).toBeLessThan(16);
    poster?.close();
  });

  it('resolves the poster timestamp to the key packet at or before the target', async () => {
    // prd 3.25.2
    const clip = await makeKeyedVideo([2, 5]);

    const times = await withTrack(clip, async (track) => [
      await posterTimestamp(track, 0.3),
      await posterTimestamp(track, 0.5),
      await posterTimestamp(track, 0.1),
    ]);

    expect(times).toEqual([0.2, 0.5, 0]);
  });

  it('keeps the target timestamp when there is no key packet at or before it', async () => {
    // prd 3.25.2: no key packet → fall back (exact sample, then the first frame)
    const clip = await makeKeyedVideo([2]);
    vi.spyOn(EncodedPacketSink.prototype, 'getKeyPacket').mockResolvedValue(null);

    const time = await withTrack(clip, (track) => posterTimestamp(track, 0.3));

    expect(time).toBe(0.3);
  });

  it('decodes the exact 10% frame when the key packet lookup fails', async () => {
    // prd 3.25.2: a getKeyPacket failure never fails the poster
    const clip = await makeKeyedVideo([2]);
    // Only the poster's own lookup fails; the sample sink's internal seek still works.
    const lookup = vi.spyOn(EncodedPacketSink.prototype, 'getKeyPacket');
    lookup.mockRejectedValueOnce(new Error('broken'));

    const poster = await videoPoster(clip);

    expect(poster && Math.abs(centreRed(poster) - 120)).toBeLessThan(16);
    poster?.close();
  });

  it('applies the container rotation once and downscales to the tier-1 size', async () => {
    const clip = await makeVideo({ container: 'mov', width: 640, height: 320, rotation: 90 });

    const poster = await videoPoster(clip);

    expect(poster && [poster.width, poster.height]).toEqual([128, 256]);
    poster?.close();
  });

  it('returns null when the codec is unsupported', async () => {
    // prd 3.2.3: codec unsupported → no poster (e.g. HEVC in headless Chromium)
    const clip = await makeVideo({ container: 'mp4', width: 64, height: 32 });

    const poster = await videoPoster(clip, {
      Decoder: fakeVideoDecoder({ supported: false }).Decoder,
    });

    expect(poster).toBeNull();
  });

  it('returns null when isConfigSupported rejects', async () => {
    const clip = await makeVideo({ container: 'mp4', width: 64, height: 32 });

    expect(
      await videoPoster(clip, { Decoder: fakeVideoDecoder({ supported: 'reject' }).Decoder }),
    ).toBeNull();
  });

  it('retries once when the first decode fails', async () => {
    const clip = await makeVideo({ container: 'mp4', width: 64, height: 32 });
    // eslint-disable-next-line @typescript-eslint/unbound-method -- re-bound with .apply(this)
    const real = VideoSampleSink.prototype.getSample;
    const spy = vi.spyOn(VideoSampleSink.prototype, 'getSample');
    spy.mockImplementationOnce(() =>
      Promise.reject(new DOMException('Decoding error', 'EncodingError')),
    );
    spy.mockImplementation(function (this: VideoSampleSink, ...args: Parameters<typeof real>) {
      return real.apply(this, args);
    });

    const poster = await videoPoster(clip);

    expect(poster).not.toBeNull();
    poster?.close();
  });

  it('retries a stalled seek at the same timestamp with the full timeout', async () => {
    // prd 3.2.3 (one retry) + 3.25.1.2 (poster retry and timeouts kept in the decode worker)
    const clip = await makeVideo({ container: 'mp4', width: 64, height: 32, frames: 10 });
    const stats = { hevc: 0, unsupported: 0, retries: 0, timeouts: 0, failed: 0, maxDecodeMs: 0 };
    // eslint-disable-next-line @typescript-eslint/unbound-method -- re-bound with .apply(this)
    const real = VideoSampleSink.prototype.getSample;
    const seek = vi.spyOn(VideoSampleSink.prototype, 'getSample');
    seek.mockImplementationOnce(() => new Promise(() => undefined));
    seek.mockImplementationOnce(async function (
      this: VideoSampleSink,
      ...args: Parameters<typeof real>
    ) {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return real.apply(this, args);
    });
    const poster = await videoPoster(clip, { firstAttemptMs: 5, timeoutMs: 2000, stats });
    try {
      expect(seek).toHaveBeenCalledTimes(2);
      expect(seek.mock.calls[1]?.[0]).toEqual(seek.mock.calls[0]?.[0]);
      expect(stats).toMatchObject({ retries: 1, timeouts: 1, failed: 0 });
      // prd 3.25.2: the only key frame ≤ 10% is frame 0 (red 0)
      expect(poster && centreRed(poster)).toBeLessThan(16);
    } finally {
      poster?.close();
    }
  });

  it('reports timed out attempts separately from missing posters', async () => {
    // prd 3.2.3 + 3.25.1.3: posterStats feed the performance report
    const clip = await makeVideo({ container: 'mp4', width: 64, height: 32 });
    const stats = { hevc: 0, unsupported: 0, retries: 0, timeouts: 0, failed: 0, maxDecodeMs: 0 };
    vi.spyOn(VideoSampleSink.prototype, 'getSample').mockImplementation(
      () => new Promise(() => undefined),
    );
    await expect(videoPoster(clip, { timeoutMs: 5, stats })).rejects.toMatchObject({
      code: 'E_DECODE_FAILED',
    });
    expect(stats).toMatchObject({ retries: 1, timeouts: 2, failed: 1, unsupported: 0 });
  });

  it('retries on a fresh Input after disposing the failed one', async () => {
    // T8 review M2: a failed demuxer/decoder state is never reused
    const clip = await makeVideo({ container: 'mp4', width: 64, height: 32 });
    const ids = new WeakMap<Input, number>();
    const log: string[] = [];
    let nextId = 1;
    const idOf = (i: Input): number => {
      if (!ids.has(i)) ids.set(i, nextId++);
      return ids.get(i) ?? 0;
    };
    // eslint-disable-next-line @typescript-eslint/unbound-method -- re-bound with .call(this)
    const realDispose = Input.prototype.dispose;
    vi.spyOn(Input.prototype, 'dispose').mockImplementation(function (this: Input) {
      log.push(`dispose ${String(idOf(this))}`);
      realDispose.call(this);
    });
    // eslint-disable-next-line @typescript-eslint/unbound-method -- re-bound with .apply(this)
    const realGet = VideoSampleSink.prototype.getSample;
    let calls = 0;
    vi.spyOn(VideoSampleSink.prototype, 'getSample').mockImplementation(function (
      this: VideoSampleSink,
      ...args: Parameters<typeof realGet>
    ) {
      calls++;
      log.push(`getSample ${String(calls)}`);
      if (calls === 1) return Promise.reject(new DOMException('Decoding error', 'EncodingError'));
      return realGet.apply(this, args);
    });

    const poster = await videoPoster(clip);

    // The first attempt uses the already probed track.
    expect(log).toEqual(['getSample 1', 'dispose 1', 'getSample 2', 'dispose 2']);
    poster?.close();
  });

  it('computes the duration from the container when the given one is not finite', async () => {
    // 3 s from the container → 0.3 s → key frame 2 (red 80); a 0 s duration would give frame 0
    const clip = await makeKeyedVideo([2]);

    const poster = await videoPoster(clip, { durationSec: Number.NaN });

    expect(poster && Math.abs(centreRed(poster) - 80)).toBeLessThan(16);
    poster?.close();
  });

  it('raises E_DECODE_FAILED when the decode fails twice', async () => {
    const clip = await makeVideo({ container: 'mp4', width: 64, height: 32 });
    vi.spyOn(VideoSampleSink.prototype, 'getSample').mockRejectedValue(
      new DOMException('Decoding error', 'EncodingError'),
    );

    expect(codeOf(await videoPoster(clip).catch((e: unknown) => e))).toBe('E_DECODE_FAILED');
  });

  it('raises E_DECODE_FAILED when the file is not a video', async () => {
    const error = await videoPoster(new Blob([new Uint8Array(1024).fill(7)])).catch(
      (e: unknown) => e,
    );

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
  });

  it('raises E_CANCELLED and leaves no open bitmap when aborted mid-decode', async () => {
    const clip = await makeVideo({ container: 'mp4', width: 64, height: 32 });
    const controller = new AbortController();
    // eslint-disable-next-line @typescript-eslint/unbound-method -- re-bound with .apply(this)
    const real = VideoSampleSink.prototype.getSample;
    const late: Array<Promise<unknown>> = [];
    vi.spyOn(VideoSampleSink.prototype, 'getSample').mockImplementation(function (
      this: VideoSampleSink,
      ...args: Parameters<typeof real>
    ) {
      controller.abort(); // abort while the frame is being decoded
      const p = real.apply(this, args);
      late.push(
        p.then(
          (s) => s?.close(),
          () => undefined,
        ),
      );
      return p;
    });
    const created: ImageBitmap[] = [];
    // eslint-disable-next-line @typescript-eslint/unbound-method -- re-bound with .call(this)
    const realTransfer = OffscreenCanvas.prototype.transferToImageBitmap;
    vi.spyOn(OffscreenCanvas.prototype, 'transferToImageBitmap').mockImplementation(function (
      this: OffscreenCanvas,
    ) {
      const b = realTransfer.call(this);
      created.push(b);
      return b;
    });

    const error = await videoPoster(clip, { signal: controller.signal }).catch((e: unknown) => e);
    await Promise.all(late);

    expect(codeOf(error)).toBe('E_CANCELLED');
    await expect.poll(() => created.every((b) => b.width === 0)).toBe(true);
  });
});
