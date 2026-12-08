/**
 * Fakes for `analyzeTrip` node tests: bitmaps that record `close()`, a scripted decoder, metrics
 * service and model clients. No workers, no pixels.
 */
import {
  AppError,
  type Faces,
  HIST_BINS,
  type MediaItem,
  type PhotoItem,
  type Tone,
  TONE_HIST_BINS,
  type VideoItem,
} from '@trip-pack/core';

import type { AnalysisDecoder } from '../src/analysisDecoder';
import type { AnalysisServices, MetricsService } from '../src/analyzeTrip';
import type { EmbeddingClient } from '../src/embedClient';
import { type MlFeatures, NO_ML_FEATURES } from '../src/embedding/embedder';
import type { FacesClient } from '../src/facesClient';

/** A stand-in for `ImageBitmap` that records whether it was closed. */
export class FakeBitmap {
  closed = false;
  constructor(
    readonly itemId: string,
    readonly width = 256,
    readonly height = 192,
  ) {}
  close(): void {
    this.closed = true;
  }
}

/** Every fake bitmap created (tests assert they are all closed). */
export const bitmaps: FakeBitmap[] = [];

function bitmap(itemId: string, width?: number): ImageBitmap {
  const b = new FakeBitmap(itemId, width);
  bitmaps.push(b);
  return b;
}

function idOf(b: ImageBitmap): string {
  return (b as unknown as FakeBitmap).itemId;
}

let counter = 0;

/** Resets the item counter and the bitmap registry. */
export function resetFakes(): void {
  counter = 0;
  bitmaps.length = 0;
}

const BASE_MS = Date.UTC(2026, 6, 14, 9);

/** A 4000×3000 JPEG with EXIF date, one minute after the previous item. */
export function photo(overrides: Partial<PhotoItem> = {}): PhotoItem {
  counter += 1;
  return {
    id: `trip/IMG_${String(counter)}.jpg:1000:0`,
    kind: 'photo',
    format: 'jpeg',
    fileName: `IMG_${String(counter)}.jpg`,
    relativePath: `trip/IMG_${String(counter)}.jpg`,
    sizeBytes: 1000,
    width: 4000,
    height: 3000,
    capturedAt: BASE_MS + counter * 60_000,
    capturedAtSource: 'exif',
    tzOffsetMin: 120,
    gps: null,
    device: 'Camera X',
    features: null,
    ...overrides,
  };
}

/** A PNG without camera Make: tier-1 junk `screenshot` (prd 3.3.1). */
export function screenshot(): PhotoItem {
  return photo({ format: 'png', device: null });
}

/** A 10 s MP4 with container date. */
export function video(overrides: Partial<VideoItem> = {}): VideoItem {
  counter += 1;
  return {
    id: `trip/VID_${String(counter)}.mp4:5000:0`,
    kind: 'video',
    format: 'mp4',
    fileName: `VID_${String(counter)}.mp4`,
    relativePath: `trip/VID_${String(counter)}.mp4`,
    sizeBytes: 5000,
    width: 1080,
    height: 1920,
    capturedAt: BASE_MS + counter * 60_000,
    capturedAtSource: 'container',
    tzOffsetMin: null,
    gps: null,
    device: null,
    durationSec: 10,
    features: null,
    ...overrides,
  };
}

/** Item id → an empty `File`. */
export function filesOf(items: ReadonlyArray<MediaItem>): Map<string, File> {
  return new Map(items.map((i) => [i.id, new File([], i.fileName)]));
}

/** Per-item behaviour of the fakes (by item id). */
export type Script = {
  /** tier 1 comes from the 512 decode (`keepTier2` returns it). */
  from512?: Set<string>;
  tier1Error?: Map<string, AppError | Error>;
  tier2Error?: Map<string, AppError>;
  posterNull?: Set<string>;
  posterError?: Map<string, AppError>;
  metricsError?: Map<string, AppError>;
  /** Called when tier 1 of an item starts decoding. */
  onTier1?: (itemId: string) => void;
};

/** What the fakes were asked to do. */
export type Calls = {
  tier1: string[];
  tier2: string[];
  poster: string[];
  services: number;
  disposed: string[];
};

export function newCalls(): Calls {
  return { tier1: [], tier2: [], poster: [], services: 0, disposed: [] };
}

function cancelled(): AppError {
  return new AppError('E_CANCELLED', 'cancelled');
}

function fakeDecoder(script: Script, calls: Calls): AnalysisDecoder {
  return {
    tier1(item, _file, keepTier2, signal) {
      calls.tier1.push(item.id);
      script.onTier1?.(item.id);
      if (signal.aborted) return Promise.reject(cancelled());
      const error = script.tier1Error?.get(item.id);
      if (error) return Promise.reject(error);
      const from512 = script.from512?.has(item.id) === true;
      return Promise.resolve({
        bitmap: bitmap(item.id),
        source: from512 ? 'from512' : 'exifThumb',
        tier2: from512 && keepTier2 ? bitmap(item.id, 512) : null,
      });
    },
    tier2(item, _file, signal) {
      calls.tier2.push(item.id);
      if (signal.aborted) return Promise.reject(cancelled());
      const error = script.tier2Error?.get(item.id);
      return error ? Promise.reject(error) : Promise.resolve(bitmap(item.id, 512));
    },
    poster(item, _file, signal) {
      calls.poster.push(item.id);
      if (signal.aborted) return Promise.reject(cancelled());
      const error = script.posterError?.get(item.id);
      if (error) return Promise.reject(error);
      return Promise.resolve(script.posterNull?.has(item.id) ? null : bitmap(item.id));
    },
    clone: (b) => Promise.resolve(bitmap(idOf(b), b.width)),
    dispose: () => calls.disposed.push('decoder'),
  };
}

/** Tone the fake metrics service returns for every tier-2 image (prd 3.20.1). */
export const TONE: Tone = {
  lumaHist: new Float32Array(TONE_HIST_BINS).fill(1 / TONE_HIST_BINS),
  midMean: [0.5, 0.45, 0.4],
};

/** dHash derived from the item id so different items differ. */
function hashOf(itemId: string): bigint {
  let h = 0n;
  for (const c of itemId) h = (h * 31n + BigInt(c.charCodeAt(0))) & ((1n << 64n) - 1n);
  return h;
}

function fakeMetrics(script: Script, calls: Calls, size: number): MetricsService {
  const run = <T>(b: ImageBitmap, signal: AbortSignal, value: () => T): Promise<T> => {
    b.close();
    if (signal.aborted) return Promise.reject(cancelled());
    const error = script.metricsError?.get(idOf(b));
    return error ? Promise.reject(error) : Promise.resolve(value());
  };
  return {
    size,
    tier1: (b, signal) =>
      run(b, signal, () => ({
        dHash: hashOf(idOf(b)),
        hist: new Float32Array(HIST_BINS).fill(1 / HIST_BINS),
      })),
    tier2: (b, signal) =>
      run(b, signal, () => ({
        sharpness: 120,
        sharpnessTileMax: 300,
        exposure: 0.6,
        colorfulness: 0.3,
        tone: TONE,
      })),
    dispose: () => calls.disposed.push('metrics'),
  };
}

/** Real-looking ML features. */
export const ML: MlFeatures = {
  embedding: Float32Array.from([0.6, 0.8]),
  zeroShot: { travel: 0.9, screenshot: 0.03, document: 0.04, accidental: 0.03 },
  subject: {
    people: 0.6,
    landscape: 0.2,
    city: 0.1,
    food: 0.04,
    interior: 0.02,
    utility: 0.02,
    nightlife: 0.01,
    animal: 0.01,
  },
  aesthetic: 5.0,
  aestheticPrompt: 0.55,
};

/** One face, as a ready face client returns it. */
export const ONE_FACE: Faces = {
  count: 1,
  boxes: [{ x: 0.4, y: 0.3, w: 0.2, h: 0.3 }],
  smile: 0.8,
  eyesOpen: 1,
  jawOpen: 0.2,
  identities: [null],
};

/** Behaviour of a fake model client. */
export type ClientScript = {
  /** null = degraded from the start (identity null, warning set). */
  identity: string | null;
  /** Degrade after this many successful analyses (mid-run failure). */
  degradeAfter?: number;
};

function loadFailed(asset: string): AppError {
  return new AppError('E_MODEL_LOAD_FAILED', `${asset} unavailable`, { details: { asset } });
}

/** Shared degrade state of a fake client. */
class Degrade {
  warning: AppError | null = null;
  private readonly listeners: Array<(w: AppError) => void> = [];
  analyses = 0;
  constructor(
    private readonly asset: string,
    readonly script: ClientScript,
  ) {
    if (script.identity === null) this.warning = loadFailed(asset);
  }
  /** True when this analysis must return null (degraded now or from this call on). */
  next(): boolean {
    if (this.warning !== null) return true;
    this.analyses += 1;
    if (this.script.degradeAfter !== undefined && this.analyses > this.script.degradeAfter) {
      this.warning = loadFailed(this.asset);
      this.listeners.splice(0).forEach((l) => l(this.warning as AppError));
      return true;
    }
    return false;
  }
  onDegraded(listener: (w: AppError) => void): void {
    if (this.warning !== null) listener(this.warning);
    else this.listeners.push(listener);
  }
}

function fakeEmbedding(script: ClientScript, calls: Calls): EmbeddingClient {
  const state = new Degrade('embedding', script);
  return {
    get status() {
      return state.warning === null ? 'ready' : 'degraded';
    },
    identity: script.identity,
    get warning() {
      return state.warning;
    },
    onDegraded: (l) => state.onDegraded(l),
    analyze(input, signal) {
      (input as ImageBitmap).close();
      if (signal?.aborted === true) return Promise.reject(cancelled());
      return Promise.resolve(state.next() ? NO_ML_FEATURES : ML);
    },
    dispose: () => calls.disposed.push('embedding'),
  };
}

function fakeFaces(script: ClientScript, calls: Calls): FacesClient {
  const state = new Degrade('faces', script);
  return {
    get status() {
      return state.warning === null ? 'ready' : 'degraded';
    },
    identity: script.identity,
    get warning() {
      return state.warning;
    },
    onDegraded: (l) => state.onDegraded(l),
    analyze(input, signal) {
      (input as ImageBitmap).close();
      if (signal?.aborted === true) return Promise.reject(cancelled());
      return Promise.resolve(state.next() ? null : ONE_FACE);
    },
    dispose: () => calls.disposed.push('faces'),
  };
}

/** Options of {@link fakeServices}. */
export type FakeServicesOptions = {
  readonly script?: Script;
  readonly embedding?: ClientScript;
  readonly faces?: ClientScript;
  readonly size?: number;
  /** Replaces the embedding start (e.g. a model load that never finishes). */
  readonly startEmbedding?: () => Promise<EmbeddingClient>;
};

/** Identities the ready fake clients report. */
export const EMBED_ID = 'clip-fake:int8:wasm|head|prompts-v1';
export const FACES_ID = 'faces:fake';

/** A `createServices` factory over the fakes; `calls` records what happened. */
export function fakeServices(
  calls: Calls,
  options: FakeServicesOptions = {},
): () => AnalysisServices {
  const script = options.script ?? {};
  return () => {
    calls.services += 1;
    return {
      decoder: fakeDecoder(script, calls),
      metrics: fakeMetrics(script, calls, options.size ?? 2),
      startEmbedding:
        options.startEmbedding ??
        (() => Promise.resolve(fakeEmbedding(options.embedding ?? { identity: EMBED_ID }, calls))),
      startFaces: (signal) =>
        signal.aborted
          ? Promise.reject(cancelled())
          : Promise.resolve(fakeFaces(options.faces ?? { identity: FACES_ID }, calls)),
    };
  };
}
