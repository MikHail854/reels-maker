/**
 * Default dependencies of `runTrip`: the analysis services over the shipped models (served
 * same-origin from `/models/`, COEP), the ML JSON assets and the geo dataset of
 * `@trip-pack/assets`, the browser time zone. Assets are loaded lazily, once per page. Also the
 * caption assets of the review (prd 3.22.8), outside `runTrip`.
 */
import {
  type AnalysisCache,
  type AnalysisServices,
  CACHE_DB_NAME,
  clearAnalysisFeatures,
  createAnalysisServices,
  embeddingStandby,
  expectedModelIdentities,
  type ModelIdentities,
  openAnalysisCache,
} from '@trip-pack/analysis-web';
import {
  type AppError,
  decodeGeoDataset,
  type GeoDataset,
  type OffsetResolver,
} from '@trip-pack/core';
import { browserOffsetMin, detectCapabilities } from '@trip-pack/media-web';

import { type CaptionAssets, loadCaptionAssets } from './captions';
import { reportRunError } from './errors';

/** Same-origin base URL of the model files (`apps/web/public/models/`, T13/T14). */
export const MODELS_BASE_URL = '/models/';
/** MediaPipe Tasks Vision wasm folder served from `public/` (T14 note). */
// Versioned folder (tools/ml/install_app_models.py MEDIAPIPE_VERSION): a package bump changes the URL,
// so no stale HTTP-cached wasm is served after a deploy (T22).
export const MEDIAPIPE_WASM_BASE_URL = '/models/mediapipe/wasm-1.3.0/';

/** `modelTag` of the cache handle used for overrides only (overrides are not model-specific). */
export const OVERRIDES_CACHE_TAG = 'overrides';

/** Injectable dependencies of `runTrip` (tests replace models, cache, geo). */
export type RunTripDeps = {
  /** Creates the analysis services of one run (disposed by `analyzeTrip`). */
  readonly createServices: () => AnalysisServices;
  /** Identities of the shipped models (cache key read before any model loads). */
  readonly expected: ModelIdentities;
  /** Opens the analysis cache (features under `modelTag`, overrides per trip key). */
  readonly openCache: (
    modelTag: string,
    onWarning: (warning: AppError) => void,
  ) => Promise<AnalysisCache>;
  /** Loads the reverse-geocoding dataset; null when unavailable (chapters without places). */
  readonly loadGeo: () => Promise<GeoDataset | null>;
  /** Browser UTC offset at an instant (prd 3.1.6, 3.6.1). */
  readonly offsetResolver: OffsetResolver;
  /** Asks the browser to keep the cache (`navigator.storage.persist()`, T9 note). */
  readonly persistStorage: () => Promise<void>;
};

let persistRequested = false;

/** `navigator.storage.persist()` once per page (reduces eviction of the cache, T9 note). */
export async function persistStorageOnce(): Promise<void> {
  if (persistRequested) return;
  persistRequested = true;
  await navigator.storage?.persist?.().catch(() => false);
}

let geoPromise: Promise<GeoDataset | null> | null = null;

/** Fetches and decodes the shipped GeoNames grid once (same-origin asset, no user data). */
export function loadShippedGeo(): Promise<GeoDataset | null> {
  geoPromise ??= (async () => {
    try {
      const { default: url } = await import('@trip-pack/assets/geo/cities.bin?url');
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
      return decodeGeoDataset(await response.arrayBuffer());
    } catch (error) {
      reportRunError(error, 'geo dataset load'); // logged once with an id; chapters get no places
      return null;
    }
  })();
  return geoPromise;
}

/** The parsed `@trip-pack/assets/ml` JSON files (lazy: ≈ 57 KB). */
async function loadMlAssets() {
  const [prompts, aestheticHead, selfCheck] = await Promise.all([
    import('@trip-pack/assets/ml/prompts.json'),
    import('@trip-pack/assets/ml/aesthetic-head.json'),
    import('@trip-pack/assets/ml/selfcheck.json'),
  ]);
  return {
    prompts: prompts.default,
    aestheticHead: aestheticHead.default,
    selfCheck: selfCheck.default,
  };
}

let clearIdleEmbedding: (() => void) | undefined;
export async function resetAnalysisCache(): Promise<void> {
  clearIdleEmbedding?.();
  await clearAnalysisFeatures();
}

let defaults: Promise<RunTripDeps> | null = null;

/** Production dependencies (capability probe and assets once per page). */
export function defaultRunTripDeps(): Promise<RunTripDeps> {
  defaults ??= (async () => {
    const [capabilities, assets] = await Promise.all([detectCapabilities(), loadMlAssets()]);
    const embedding = { baseUrl: MODELS_BASE_URL, assets, pixelCacheDb: CACHE_DB_NAME };
    // No standby on mobile, unknown/low memory, or hidden pages.
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 0;
    const standby =
      memory >= 8 && navigator.hardwareConcurrency >= 8 && matchMedia('(pointer: fine)').matches
        ? embeddingStandby({ init: embedding }, () => document.visibilityState === 'visible')
        : null;
    if (standby) {
      clearIdleEmbedding = standby.clear;
      window.addEventListener('pagehide', standby.clear);
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) standby.clear();
      });
    }
    return {
      createServices: () => {
        const services = createAnalysisServices({
          heicNative: capabilities.flags.heicNative,
          embedding,
          faces: { baseUrl: MODELS_BASE_URL, wasmBaseUrl: MEDIAPIPE_WASM_BASE_URL },
        });
        return standby
          ? { ...services, startEmbedding: standby.start, retainEmbedding: standby.retain }
          : services;
      },
      expected: expectedModelIdentities(assets),
      openCache: (modelTag, onWarning) => openAnalysisCache({ modelTag, onWarning }),
      loadGeo: loadShippedGeo,
      offsetResolver: browserOffsetMin,
      persistStorage: persistStorageOnce,
    };
  })();
  return defaults;
}

let captionAssets: Promise<CaptionAssets | null> | null = null;

/**
 * Caption assets (phrase bank + scene matrix, prd 3.22.8.3–8.4) once per page; `null` when the
 * bank failed to load (logged once with an error id; the review shows no caption row). Not
 * retried: `@trip-pack/assets` memoizes its rejected chunk import, so only a page reload can
 * recover from a failed chunk load (e.g. after a deploy).
 */
export function loadCaptionAssetsOnce(): Promise<CaptionAssets | null> {
  captionAssets ??= loadCaptionAssets().catch((error: unknown) => {
    reportRunError(error, 'caption assets load');
    return null;
  });
  return captionAssets;
}
