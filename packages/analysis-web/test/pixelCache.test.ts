import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';

import { openClipCache } from '../src/cache';
import { PixelCache } from '../src/embedding/pixelCache';

const pixels = { width: 2, height: 1, data: new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]) };
const vector = new Float32Array([0.6, 0.8]);

describe('CLIP pixel cache', () => {
  it('shares a pending inference and releases the entry afterwards', async () => {
    const cache = new PixelCache({
      get: () => Promise.resolve(null),
      put: vi.fn(),
      close: vi.fn(),
    });
    let finish!: (v: Float32Array) => void;
    const deferred = new Promise<Float32Array>((resolve) => {
      finish = resolve;
    });
    const infer = vi.fn(() => deferred);
    const digest = vi.spyOn(crypto.subtle, 'digest').mockResolvedValue(new ArrayBuffer(32));
    try {
      const jobs = [cache.embed(pixels, 2, infer), cache.embed(pixels, 2, infer)];
      await vi.waitFor(() => expect(infer).toHaveBeenCalledOnce());
      finish(vector);
      const [a, b] = await Promise.all(jobs);
      expect(a?.vector).toEqual(b?.vector);
      expect(a?.vector).not.toBe(b?.vector);
      expect(infer).toHaveBeenCalledOnce();
      await cache.embed(pixels, 2, infer);
      expect(infer).toHaveBeenCalledTimes(2);
    } finally {
      digest.mockRestore();
    }
  });
  it('reuses exact input across workers, isolating dimensions, pixels and model versions', async () => {
    const db = 'pixel-cache-exact';
    const infer = vi.fn(() => Promise.resolve(vector));
    const first = new PixelCache(await openClipCache('v1', db));
    expect((await first.embed(pixels, 2, infer)).hit).toBe(false);
    first.close();
    const next = new PixelCache(await openClipCache('v1', db));
    const padded = new Uint8ClampedArray(12);
    padded.set(pixels.data, 2);
    const hit = await next.embed({ ...pixels, data: padded.subarray(2, 10) }, 2, infer);
    expect(hit).toEqual({ hit: true, vector });
    expect(infer).toHaveBeenCalledTimes(1);
    expect((await next.embed({ ...pixels, width: 1, height: 2 }, 2, infer)).hit).toBe(false);
    const data = pixels.data.slice();
    data[3] = 254;
    expect((await next.embed({ ...pixels, data }, 2, infer)).hit).toBe(false);
    next.close();
    const changed = new PixelCache(await openClipCache('v2', db));
    expect((await changed.embed(pixels, 2, infer)).hit).toBe(false);
    changed.close();
  });

  it('runs inference for invalid vectors and survives a failed write', async () => {
    const close = vi.fn();
    const cache = new PixelCache({
      get: () => Promise.resolve(new Float32Array([NaN, 0])),
      put: () => Promise.reject(new Error('quota')),
      close,
    });
    const infer = () => Promise.resolve(vector);
    expect(await cache.embed(pixels, 2, infer)).toEqual({ hit: false, vector });
    expect(close).toHaveBeenCalledOnce();
    expect(await cache.embed(pixels, 2, infer)).toEqual({ hit: false, vector });
  });

  it('never masks inference errors on a failed read', async () => {
    const cache = new PixelCache({
      get: () => Promise.reject(new Error('blocked')),
      put: vi.fn(),
      close: vi.fn(),
    });
    await expect(cache.embed(pixels, 2, () => Promise.reject(new Error('model')))).rejects.toThrow(
      'model',
    );
  });
});
