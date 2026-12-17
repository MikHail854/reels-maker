/** Package identifier. */
export const PACKAGE_NAME = '@trip-pack/analysis-web';

export * from './cache';
export * from './metrics';
export type { MetricsInput, MetricsWorkerApi } from './metrics.worker';
export * from './metricsClient';
export * from './pool';
export * from './embedClient';
export type { MlAssetsInput } from './embedding/assets';
export { type Embedder, type MlFeatures, NO_ML_FEATURES } from './embedding/embedder';
export type { RgbaPixels } from './embedding/preprocess';
export { checkEmbeddingValidity, type EmbeddingValidity } from './embedding/validity';
export type { EmbedInput, EmbedWorkerInit } from './embedWorkerMain';
export * from './models';
export {
  analyzeFaces,
  type DetectedFace,
  type FaceIdentifier,
  type FaceReading,
  type FaceRuntime,
  NO_FACES,
  type SizedImage,
} from './faces/analyzer';
export type { Affine, AlignmentKeypoints, Point } from './faces/alignment';
export type { Blendshapes } from './faces/expression';
export type { PixelBox } from './faces/geometry';
export * from './facesWorkerMain';
export * from './facesClient';
export * from './analysisDecoder';
export * from './decodeClient';
export {
  type DecodeReply,
  type DecodeStats,
  type DecodeWorkerApi,
  type HevcQueueStats,
  type WorkerTier1,
} from './decodeWorkerMain';
export * from './analysisServices';
export * from './analyzeTrip';
