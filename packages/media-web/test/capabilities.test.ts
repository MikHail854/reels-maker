import { AppError } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import {
  assertSupportedBrowser,
  type CapabilityEnv,
  detectCapabilities,
  missingEssentials,
  probeHeicNative,
} from '../src/capabilities';

/** The real globals as a plain env, with some APIs removed. */
function envWithout(...names: Array<keyof CapabilityEnv>): CapabilityEnv {
  const env: Record<string, unknown> = {
    Worker: globalThis.Worker,
    OffscreenCanvas: globalThis.OffscreenCanvas,
    indexedDB: globalThis.indexedDB,
    crypto: globalThis.crypto,
    VideoDecoder: globalThis.VideoDecoder,
    createImageBitmap: globalThis.createImageBitmap.bind(globalThis),
    ImageDecoder: (globalThis as CapabilityEnv).ImageDecoder,
    showDirectoryPicker: (globalThis as CapabilityEnv).showDirectoryPicker,
    document: globalThis.document,
    crossOriginIsolated: globalThis.crossOriginIsolated,
  };
  for (const n of names) env[n] = undefined;
  return env;
}

describe('missingEssentials', () => {
  it('reports nothing missing when running in Chromium', () => {
    expect(missingEssentials()).toEqual([]);
  });

  it('reports each essential API when it is missing', () => {
    // prd §4: Workers / OffscreenCanvas / WebGL2 / IndexedDB
    expect(missingEssentials(envWithout('Worker'))).toEqual(['workers']);
    expect(missingEssentials(envWithout('indexedDB'))).toEqual(['indexedDb']);
    expect(missingEssentials(envWithout('OffscreenCanvas'))).toEqual(['offscreenCanvas', 'webgl2']);
    expect(missingEssentials(envWithout('crypto'))).toEqual(['webCrypto']);
  });
});

/** The real env with an OffscreenCanvas that exists but has no WebGL2 context. */
function envWithoutWebgl2(): CapabilityEnv {
  class NoWebgl2Canvas {
    getContext(): null {
      return null;
    }
  }
  return { ...envWithout(), OffscreenCanvas: NoWebgl2Canvas as unknown as typeof OffscreenCanvas };
}

describe('missingEssentials — WebGL2', () => {
  it('reports only webgl2 when OffscreenCanvas has no WebGL2 context', () => {
    // prd §4: WebGL2 is essential on its own
    expect(missingEssentials(envWithoutWebgl2())).toEqual(['webgl2']);
  });

  it('throws E_UNSUPPORTED_BROWSER when only WebGL2 is missing', () => {
    // prd §4 E_UNSUPPORTED_BROWSER (blocking)
    let error: unknown = null;
    try {
      assertSupportedBrowser(missingEssentials(envWithoutWebgl2()));
    } catch (e) {
      error = e;
    }

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('E_UNSUPPORTED_BROWSER');
    expect((error as AppError).details?.missing).toBe('webgl2');
  });
});

describe('assertSupportedBrowser', () => {
  it('throws E_UNSUPPORTED_BROWSER listing the APIs when some are missing', () => {
    // prd §4 E_UNSUPPORTED_BROWSER (blocking)
    let error: unknown = null;
    try {
      assertSupportedBrowser(missingEssentials(envWithout('Worker', 'indexedDB')));
    } catch (e) {
      error = e;
    }

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('E_UNSUPPORTED_BROWSER');
    expect((error as AppError).severity).toBe('blocking');
    expect((error as AppError).details?.missing).toBe('workers,indexedDb');
  });

  it('passes when nothing is missing', () => {
    expect(() => assertSupportedBrowser([])).not.toThrow();
  });
});

describe('detectCapabilities', () => {
  it('returns boolean feature flags when probing Chromium', async () => {
    const caps = await detectCapabilities();

    expect(caps.missing).toEqual([]);
    expect(caps.flags.webCodecs).toBe(true);
    expect(caps.flags.folderPick).toBe(true);
    expect(typeof caps.flags.hevcWebCodecs).toBe('boolean');
    expect(typeof caps.flags.heicNative).toBe('boolean');
    expect(caps.flags.directoryExport).toBe(
      typeof (globalThis as CapabilityEnv).showDirectoryPicker === 'function',
    );
  });

  it('probes native HEIC with the embedded sample when no sample is given', async () => {
    // T5 review: ImageDecoder.isTypeSupported alone gives false negatives on Safari
    const seen: unknown[] = [];
    const env: CapabilityEnv = {
      ...envWithout(),
      createImageBitmap: async (image: unknown) => {
        seen.push(image);
        return createImageBitmap(new ImageData(2, 2));
      },
    };

    const caps = await detectCapabilities({ env });

    expect(caps.flags.heicNative).toBe(true);
    expect(seen[0]).toBeInstanceOf(Blob);
    expect(seen[0] instanceof Blob && seen[0].type).toBe('image/heic');
  });

  it('reports no native HEIC in headless Chromium when probing the embedded sample', async () => {
    // T2: Chromium cannot decode HEIC with createImageBitmap
    expect((await detectCapabilities()).flags.heicNative).toBe(false);
  });

  it('reports HEVC and directory export as absent when the APIs are missing', async () => {
    const caps = await detectCapabilities({
      env: envWithout('VideoDecoder', 'showDirectoryPicker'),
    });

    expect(caps.flags.hevcWebCodecs).toBe(false);
    expect(caps.flags.hevcMain10WebCodecs).toBe(false);
    expect(caps.flags.webCodecs).toBe(false);
    expect(caps.flags.directoryExport).toBe(false);
  });

  it('treats a throwing isConfigSupported as unsupported', async () => {
    const env = {
      ...envWithout(),
      VideoDecoder: class {
        static isConfigSupported(): Promise<never> {
          return Promise.reject(new TypeError('bad config'));
        }
      } as unknown as typeof VideoDecoder,
    };

    const caps = await detectCapabilities({ env });

    expect(caps.flags.hevcWebCodecs).toBe(false);
  });
});

describe('probeHeicNative', () => {
  it('returns false when the sample cannot be decoded', async () => {
    expect(await probeHeicNative(envWithout(), new Blob([new Uint8Array(32)]))).toBe(false);
  });

  it('returns true when the sample decodes', async () => {
    // prd 3.2.4: native HEIC decode probe
    const canvas = new OffscreenCanvas(2, 2);
    canvas.getContext('2d')?.fillRect(0, 0, 2, 2);
    const png = await canvas.convertToBlob({ type: 'image/png' });

    expect(await probeHeicNative(envWithout(), png)).toBe(true);
  });

  it('returns false without a sample and without ImageDecoder', async () => {
    expect(await probeHeicNative(envWithout('ImageDecoder'))).toBe(false);
  });
});
