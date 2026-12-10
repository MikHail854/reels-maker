/**
 * Browser capability check (prd §4 `E_UNSUPPORTED_BROWSER`) and optional feature flags.
 * Feature probes only — never user-agent sniffing (planning §3, reels-media-pipeline §7).
 */
import { AppError } from '@trip-pack/core';

import { heicSampleBlob } from './heicSample';

/** Essential APIs: missing any of them blocks the app (prd §4). */
export const ESSENTIAL_FEATURES = [
  'workers',
  'offscreenCanvas',
  'webgl2',
  'indexedDb',
  'webCrypto',
] as const;

/** Name of an essential API. */
export type EssentialFeature = (typeof ESSENTIAL_FEATURES)[number];

/** Optional features; their absence degrades a path but never blocks. */
export type FeatureFlags = {
  /** `createImageBitmap` decodes HEIC natively; else libheif-js (prd 3.2.4). */
  readonly heicNative: boolean;
  /** WebCodecs `VideoDecoder` accepts HEVC Main (iPhone video posters, prd 3.2.3). */
  readonly hevcWebCodecs: boolean;
  /** WebCodecs `VideoDecoder` accepts HEVC Main10 (iPhone HDR video). */
  readonly hevcMain10WebCodecs: boolean;
  /** `VideoDecoder` exists at all. */
  readonly webCodecs: boolean;
  /** `showDirectoryPicker` exists: save into a picked folder (prd 3.12.6, 3.22.7). */
  readonly directoryExport: boolean;
  /** `<input webkitdirectory>` folder pick (prd 3.1.1). */
  readonly folderPick: boolean;
  /** COOP/COEP active (multi-threaded WASM). */
  readonly crossOriginIsolated: boolean;
};

/** Result of {@link detectCapabilities}. */
export type Capabilities = {
  /** Essential APIs that are missing; empty = supported browser. */
  readonly missing: ReadonlyArray<EssentialFeature>;
  readonly flags: FeatureFlags;
};

/** The globals the probes look at (`globalThis` by default); injectable for tests. */
export type CapabilityEnv = {
  readonly Worker?: unknown;
  readonly OffscreenCanvas?: typeof OffscreenCanvas;
  readonly indexedDB?: IDBFactory | null;
  readonly crypto?: Crypto;
  readonly VideoDecoder?: typeof VideoDecoder;
  readonly createImageBitmap?: typeof createImageBitmap;
  readonly ImageDecoder?: { isTypeSupported(type: string): Promise<boolean> };
  readonly showDirectoryPicker?: unknown;
  readonly document?: Document;
  readonly crossOriginIsolated?: boolean;
};

/** HEVC probe configs (iPhone 1080p Main, 4K Main10 HDR). */
const HEVC_MAIN = { codec: 'hvc1.1.6.L123.B0', codedWidth: 1920, codedHeight: 1080 };
const HEVC_MAIN10 = { codec: 'hvc1.2.4.L153.B0', codedWidth: 3840, codedHeight: 2160 };

function hasWebgl2(env: CapabilityEnv): boolean {
  if (typeof env.OffscreenCanvas !== 'function') return false;
  try {
    const gl = new env.OffscreenCanvas(1, 1).getContext('webgl2');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

/** Essential APIs missing in `env` (prd §4: Workers / OffscreenCanvas / WebGL2 / IndexedDB). */
export function missingEssentials(env: CapabilityEnv = globalThis): EssentialFeature[] {
  const present: Record<EssentialFeature, boolean> = {
    workers: typeof env.Worker === 'function',
    offscreenCanvas: typeof env.OffscreenCanvas === 'function',
    webgl2: hasWebgl2(env),
    indexedDb: typeof env.indexedDB === 'object' && env.indexedDB !== null,
    // SHA-256 of partial file content (prd 3.1.4) needs SubtleCrypto (secure context).
    webCrypto: typeof env.crypto?.subtle?.digest === 'function',
  };
  return ESSENTIAL_FEATURES.filter((f) => !present[f]);
}

/**
 * Throws when an essential API is missing.
 *
 * @throws AppError `E_UNSUPPORTED_BROWSER` with the missing features in `details.missing`
 */
export function assertSupportedBrowser(missing: ReadonlyArray<EssentialFeature>): void {
  if (missing.length === 0) return;
  throw new AppError('E_UNSUPPORTED_BROWSER', 'Browser lacks essential APIs', {
    details: { missing: missing.join(',') },
  });
}

async function decoderSupports(env: CapabilityEnv, config: VideoDecoderConfig): Promise<boolean> {
  if (typeof env.VideoDecoder !== 'function') return false;
  // isConfigSupported may throw TypeError on configs the browser considers malformed.
  const result = await env.VideoDecoder.isConfigSupported(config).catch(() => ({
    supported: false,
  }));
  return result.supported === true;
}

/**
 * Native HEIC decode probe: decodes `sample` (a tiny HEIC) with `createImageBitmap`.
 * Without a sample, falls back to `ImageDecoder.isTypeSupported('image/heic')`.
 */
export async function probeHeicNative(
  env: CapabilityEnv = globalThis,
  sample?: Blob,
): Promise<boolean> {
  if (sample !== undefined && typeof env.createImageBitmap === 'function') {
    try {
      const bitmap = await env.createImageBitmap(sample);
      const ok = bitmap.width > 0;
      bitmap.close();
      return ok;
    } catch {
      return false;
    }
  }
  const decoder = env.ImageDecoder;
  if (!decoder) return false;
  return decoder.isTypeSupported('image/heic').catch(() => false);
}

/** Options of {@link detectCapabilities}. */
export type DetectOptions = {
  readonly env?: CapabilityEnv;
  /**
   * Tiny HEIC sample for the native-decode probe (see {@link probeHeicNative}); default: the
   * embedded own-work sample (`heicSample.ts`). `null` = probe with `ImageDecoder` only, which
   * gives false negatives on Safari (T5 review).
   */
  readonly heicSample?: Blob | null;
};

/** Probes essentials and feature flags. Never throws; pair with {@link assertSupportedBrowser}. */
export async function detectCapabilities(options: DetectOptions = {}): Promise<Capabilities> {
  const env = options.env ?? globalThis;
  const [heicNative, hevcWebCodecs, hevcMain10WebCodecs] = await Promise.all([
    probeHeicNative(
      env,
      options.heicSample === undefined ? heicSampleBlob() : (options.heicSample ?? undefined),
    ),
    decoderSupports(env, HEVC_MAIN),
    decoderSupports(env, HEVC_MAIN10),
  ]);
  const input = typeof env.document === 'object' ? env.document.createElement('input') : null;
  return {
    missing: missingEssentials(env),
    flags: {
      heicNative,
      hevcWebCodecs,
      hevcMain10WebCodecs,
      webCodecs: typeof env.VideoDecoder === 'function',
      directoryExport:
        typeof (env as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function',
      folderPick: input !== null && 'webkitdirectory' in input,
      crossOriginIsolated: env.crossOriginIsolated === true,
    },
  };
}
