import { AppError } from '@trip-pack/core';
import { Input, VideoSampleSink } from 'mediabunny';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { videoPoster } from '../src/videoPoster';
import { fakeVideoDecoder } from './fixtures/fakes';
import { makeVideo } from './fixtures/media';
import { pixelsOf } from './fixtures/pixels';

function codeOf(e: unknown): string | null {
  return e instanceof AppError ? e.code : null;
}

afterEach(() => {
  vi.restoreAllMocks();
});

/** Red channel at the centre of a bitmap (frames of `makeVideo` have red = index × 40). */
function centreRed(bitmap: ImageBitmap): number {
  const img = pixelsOf(bitmap);
  const i = (Math.floor(img.height / 2) * img.width + Math.floor(img.width / 2)) * 4;
  return img.data[i] ?? -1;
}

describe('videoPoster', () => {
  it('takes the frame at 10% of the duration', async () => {
    // prd 3.2.3: 10 frames at 10 fps (1 s) → 0.1 s = frame 1 (red ≈ 40)
    const clip = await makeVideo({ container: 'mp4', width: 64, height: 32, frames: 10 });

    const poster = await videoPoster(clip);

    expect(poster && [poster.width, poster.height]).toEqual([64, 32]);
    expect(poster && Math.abs(centreRed(poster) - 40)).toBeLessThan(16);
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

    // 1 = probe input, 2 = failed attempt, 3 = retry
    expect(log).toEqual(['dispose 1', 'getSample 1', 'dispose 2', 'getSample 2', 'dispose 3']);
    poster?.close();
  });

  it('computes the duration from the container when the given one is not finite', async () => {
    const clip = await makeVideo({ container: 'mp4', width: 64, height: 32, frames: 10 });

    const poster = await videoPoster(clip, { durationSec: Number.NaN });

    expect(poster && Math.abs(centreRed(poster) - 40)).toBeLessThan(16);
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
