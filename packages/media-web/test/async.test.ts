import { AppError } from '@trip-pack/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { guard, Semaphore } from '../src/async';

function codeOf(e: unknown): string | null {
  return e instanceof AppError ? e.code : null;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('guard', () => {
  it('disposes a value that arrives after the abort', async () => {
    const controller = new AbortController();
    let resolveWork: (v: string) => void = () => undefined;
    const work = new Promise<string>((r) => {
      resolveWork = r;
    });
    const disposeLate = vi.fn();
    const onGiveUp = vi.fn();

    const pending = guard(work, { signal: controller.signal, disposeLate, onGiveUp }).catch(
      (e: unknown) => e,
    );
    controller.abort();
    resolveWork('late');
    const error = await pending;
    await work;

    expect(codeOf(error)).toBe('E_CANCELLED');
    expect(onGiveUp).toHaveBeenCalledTimes(1);
    await expect.poll(() => disposeLate.mock.calls).toEqual([['late']]);
  });

  it('raises E_DECODE_FAILED with reason timeout when the work times out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const onGiveUp = vi.fn();

    const pending = guard(new Promise(() => undefined), { timeoutMs: 5_000, onGiveUp }).catch(
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(4_999);
    expect(onGiveUp).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const error = await pending;

    expect(codeOf(error)).toBe('E_DECODE_FAILED');
    expect((error as AppError).details?.reason).toBe('timeout');
    expect(onGiveUp).toHaveBeenCalledTimes(1);
  });
});

describe('Semaphore', () => {
  it('hands the slot to the next waiter when released', async () => {
    const s = new Semaphore(1);
    const first = await s.acquire();
    const second = s.acquire();

    expect([s.inUse, s.waiting]).toEqual([1, 1]);
    first();
    const release = await second;

    expect([s.inUse, s.waiting]).toEqual([1, 0]);
    release();
    expect(s.inUse).toBe(0);
  });

  it('ignores a second release of the same slot', async () => {
    const s = new Semaphore(2);
    const first = await s.acquire();
    await s.acquire();

    first();
    first();

    expect(s.inUse).toBe(1);
  });

  it('raises E_CANCELLED when a waiter is aborted', async () => {
    const s = new Semaphore(1);
    const held = await s.acquire();
    const controller = new AbortController();

    const waiting = s.acquire(controller.signal).catch((e: unknown) => e);
    controller.abort();

    expect(codeOf(await waiting)).toBe('E_CANCELLED');
    held();
    expect(s.inUse).toBe(0);
  });
});
