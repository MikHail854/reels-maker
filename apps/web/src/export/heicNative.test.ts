import { afterEach, describe, expect, it, vi } from 'vitest';

const { detectCapabilities } = vi.hoisted(() => ({ detectCapabilities: vi.fn() }));

vi.mock('@trip-pack/media-web', () => ({ detectCapabilities }));

/** A fresh module: the probe is cached per page (module state). */
async function freshHeicNativeOnce(): Promise<() => Promise<boolean>> {
  vi.resetModules();
  const module = await import('./heicNative');
  return module.heicNativeOnce;
}

afterEach(() => {
  detectCapabilities.mockReset();
});

describe('heicNativeOnce', () => {
  it('reports the probe flag when the capability probe succeeds', async () => {
    detectCapabilities.mockResolvedValue({ flags: { heicNative: true } });
    const heicNativeOnce = await freshHeicNativeOnce();

    const native = await heicNativeOnce();

    expect(native).toBe(true);
  });

  it('falls back to not native when the capability probe rejects', async () => {
    detectCapabilities.mockRejectedValue(new Error('probe failed'));
    const heicNativeOnce = await freshHeicNativeOnce();

    const native = await heicNativeOnce();

    expect(native).toBe(false);
  });

  it('probes once per page when called repeatedly', async () => {
    detectCapabilities.mockResolvedValue({ flags: { heicNative: false } });
    const heicNativeOnce = await freshHeicNativeOnce();

    await heicNativeOnce();
    await heicNativeOnce();

    expect(detectCapabilities).toHaveBeenCalledTimes(1);
  });
});
