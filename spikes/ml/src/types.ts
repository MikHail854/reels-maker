import type { ZsLabel } from './config';

/** thumb-first / decode = prd 3.2.1 (≤ 256 px long side); short224 = experiment: short side 224 (no CLIP upsampling). */
export type Tier1Mode = 'thumb-first' | 'decode' | 'short224';

/** Per-face summary from MediaPipe (box area relative to frame, 0..1). */
export type FaceSummary = {
  readonly count: number;
  readonly maxBoxArea: number;
};

/** Features of one photo; everything the calibration needs except embeddings. */
export type ItemRecord = {
  /** `${hash}|${tier1Mode}|v${ANALYSIS_VERSION}` — hash of relative path + size + lastModified. */
  readonly key: string;
  readonly id: string;
  readonly ext: string;
  readonly isPng: boolean;
  readonly hasMake: boolean;
  /** EXIF GPS present (the coordinates themselves are not stored). */
  readonly hasGps: boolean;
  /** Epoch-like ms, only used for ordering/differences (EXIF wall time or lastModified). */
  readonly timeMs: number;
  readonly timeSource: 'exif' | 'lastModified';
  readonly widthPx: number;
  readonly heightPx: number;
  readonly tier1Source: 'exif-thumb' | 'heif-thumb' | 'decode' | 'short224';
  /** How the photo was decoded: browser-native or libheif (HEIC in Chrome/Edge/Firefox). */
  readonly decodePath: 'native' | 'libheif';
  /** JPEG tier-1 image (orientation applied). Stays in IndexedDB on this device. */
  readonly tier1: Blob;
  /** 64-bit difference hash as 16 hex chars (prd 3.2.1). */
  readonly dHash: string;
  readonly hist: Float32Array;
  /** Tier-2 (512 px): Laplacian variance of luma (0..255 scale). */
  readonly sharpness: number;
  /** 0..1 */
  readonly meanLuma: number;
  /** 0..1, fraction of pixels with luma ≤ 2/255 or ≥ 253/255. */
  readonly clippedFraction: number;
  /** 0..1, prd 3.5 formula. */
  readonly exposure: number;
  /** 0..1, Hasler–Süsstrunk min(1, M/100). */
  readonly colorfulness: number;
  readonly faces: FaceSummary | null;
  readonly timings: {
    readonly metaMs: number;
    readonly tier1Ms: number;
    readonly tier2Ms: number;
    readonly facesMs: number;
  };
};

export type ItemError = {
  readonly id: string;
  readonly ext: string;
  readonly code: 'E_DECODE_FAILED';
  readonly detail: string;
};

export type EmbeddingRecord = {
  /** `${modelKey}|${ep}|${itemKey}` (pipeline.embCacheKey): a re-run on another EP never reuses vectors. */
  readonly key: string;
  readonly ep: string;
  readonly embedding: Float32Array;
  readonly preprocessMs: number;
  readonly inferMs: number;
};

export type PreprocessConfig = {
  readonly resize: 'shortest-edge' | 'squash';
  readonly size: number;
  readonly crop: 'center' | 'none';
  readonly mean: readonly [number, number, number];
  readonly std: readonly [number, number, number];
};

export type ModelFile = {
  readonly path: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly source: string;
};

export type EmbeddingModelInfo = {
  readonly id: string;
  readonly title: string;
  readonly embeddingDim: number;
  readonly preprocess: PreprocessConfig;
  readonly licenseSpdx: string;
  readonly licenseVerdict: string;
  readonly aestheticHead: string | null;
  /** variant → file, e.g. `quantized`, `fp16`. */
  readonly vision: Readonly<Record<string, ModelFile>>;
};

export type PromptSet = {
  readonly modelId: string;
  readonly labels: readonly ZsLabel[];
  readonly logitScale: number;
  /** label-major matrix: labels.length × dim (centroids). */
  readonly centroids: Float32Array;
  /** prompt-major matrix + label index per prompt (for "sum over prompts" mode). */
  readonly prompts: Float32Array;
  readonly promptLabel: readonly number[];
  readonly dim: number;
};

export type AestheticHead = {
  readonly id: string;
  readonly embeddingModel: string;
  readonly weights: Float32Array;
  readonly bias: number;
};

export type ZsMode = 'centroid' | 'sum-prompts';

export type TimingStats = {
  readonly n: number;
  readonly meanMs: number;
  readonly medianMs: number;
  readonly p95Ms: number;
};

export type EmbedBenchResult = {
  readonly model: string;
  readonly variant: string;
  readonly ep: string;
  readonly threads: number;
  readonly ok: boolean;
  readonly error?: string;
  readonly fileMb: number;
  readonly fetchMs: number;
  readonly sessionMs: number;
  readonly firstRunMs: number;
  readonly preprocess: TimingStats;
  readonly infer: TimingStats;
  readonly imagesPerSec: number;
};

export type FaceBenchResult = {
  readonly task: 'detector' | 'landmarker';
  readonly ok: boolean;
  readonly error?: string;
  readonly initMs: number;
  readonly perImage: TimingStats;
  readonly facesFound: number;
  readonly imagesWithFaces: number;
};
