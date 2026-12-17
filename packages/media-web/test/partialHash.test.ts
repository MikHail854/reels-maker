import { AppError } from '@trip-pack/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { headTailHash, PARTIAL_HASH_CHUNK_BYTES } from '../src/partialHash';

const CHUNK = PARTIAL_HASH_CHUNK_BYTES;

async function sha256Hex(data: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

afterEach(() => {
  vi.restoreAllMocks();
});

function bytes(length: number, seed: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (i * 31 + seed) & 0xff;
  return out;
}

describe('headTailHash', () => {
  it('reads a small file once while preserving the doubled hash input', async () => {
    const data = bytes(1024, 9);
    const file = new Blob([data]);
    const slice = vi.spyOn(file, 'slice');
    expect(await headTailHash(file)).toBe(await sha256Hex(concatBytes(data, data)));
    expect(slice).toHaveBeenCalledTimes(1);
  });

  it('returns the same hash when copies are byte-identical', async () => {
    // prd 3.1.4
    const data = bytes(3 * CHUNK, 1);

    const a = await headTailHash(new File([data], 'a.jpg'));
    const b = await headTailHash(new File([data], 'copy/a.jpg'));

    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it('returns a different hash when the head or the tail differs', async () => {
    // prd 3.1.4
    const data = bytes(3 * CHUNK, 1);
    const headChanged = data.slice();
    headChanged[10] = (headChanged[10] ?? 0) ^ 0xff;
    const tailChanged = data.slice();
    tailChanged[data.length - 10] = (tailChanged[data.length - 10] ?? 0) ^ 0xff;

    const base = await headTailHash(new Blob([data]));

    expect(await headTailHash(new Blob([headChanged]))).not.toBe(base);
    expect(await headTailHash(new Blob([tailChanged]))).not.toBe(base);
  });

  it('ignores a changed byte when it lies between the first and the last 64 KB', async () => {
    // prd 3.1.4
    const data = bytes(3 * CHUNK, 1);
    const middleChanged = data.slice();
    middleChanged[CHUNK + 100] = (middleChanged[CHUNK + 100] ?? 0) ^ 0xff;

    expect(await headTailHash(new Blob([middleChanged]))).toBe(
      await headTailHash(new Blob([data])),
    );
  });

  it('reads only two slices when the file is large', async () => {
    // prd 3.13: partial reads via Blob.slice
    const file = new File([bytes(3 * CHUNK, 2)], 'big.mov');
    const whole = vi.spyOn(file, 'arrayBuffer');
    const slice = vi.spyOn(file, 'slice');

    await headTailHash(file);

    expect(whole).not.toHaveBeenCalled();
    expect(slice).toHaveBeenCalledWith(0, CHUNK);
    expect(slice).toHaveBeenCalledWith(2 * CHUNK);
  });

  it('hashes files smaller than one chunk', async () => {
    expect(await headTailHash(new Blob([bytes(10, 3)]))).toMatch(/^[0-9a-f]{64}$/);
  });

  it('returns the SHA-256 known answer of "abcabc" when the file is "abc"', async () => {
    // prd 3.1.4: head ‖ tail of a file smaller than one chunk = the content twice
    expect(await headTailHash(new Blob(['abc']))).toBe(
      'bbb59da3af939f7af5f360f2ceb80a496e3bae1cd87dde426db0ae40677e1c2c',
    );
  });

  it('returns the SHA-256 of the empty string when the file is empty', async () => {
    expect(await headTailHash(new Blob([]))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('hashes the content twice when the file is exactly 64 KB', async () => {
    // prd 3.1.4: head and tail are the same 64 KB
    const data = bytes(CHUNK, 4);

    expect(await headTailHash(new Blob([data]))).toBe(await sha256Hex(concatBytes(data, data)));
  });

  it('hashes every byte once when the file is exactly 128 KB', async () => {
    // prd 3.1.4: head and tail meet without overlap or gap
    const data = bytes(2 * CHUNK, 5);

    expect(await headTailHash(new Blob([data]))).toBe(await sha256Hex(data));
  });

  it('skips the single middle byte when the file is 128 KB + 1', async () => {
    // prd 3.1.4: only the first and the last 64 KB are hashed
    const data = bytes(2 * CHUNK + 1, 6);
    const middleChanged = data.slice();
    middleChanged[CHUNK] = (middleChanged[CHUNK] ?? 0) ^ 0xff;
    const expected = await sha256Hex(
      concatBytes(data.subarray(0, CHUNK), data.subarray(CHUNK + 1)),
    );

    expect(await headTailHash(new Blob([data]))).toBe(expected);
    expect(await headTailHash(new Blob([middleChanged]))).toBe(expected);
  });

  it('raises E_INTERNAL when the SHA-256 digest rejects', async () => {
    // prd §4 E_INTERNAL: an unexpected failure, not a bad file
    vi.spyOn(crypto.subtle, 'digest').mockRejectedValue(new DOMException('boom', 'OperationError'));

    const error: unknown = await headTailHash(new Blob([bytes(10, 3)])).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('E_INTERNAL');
  });

  it('raises E_DECODE_FAILED when the file cannot be read', async () => {
    // prd §4 E_DECODE_FAILED
    const file = new File([bytes(10, 3)], 'gone.jpg');
    vi.spyOn(file, 'slice').mockReturnValue({
      arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')),
    } as unknown as Blob);

    const error: unknown = await headTailHash(file).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('E_DECODE_FAILED');
  });
});
