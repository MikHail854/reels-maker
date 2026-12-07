/**
 * Classification of run warnings for the UI (prd §4): which model an `E_MODEL_LOAD_FAILED` is
 * about, and a dedupe key per warning kind (the same warning may arrive more than once, e.g. a
 * storage warning from every cache open).
 */
import { AppError } from '@trip-pack/core';

/**
 * `details.asset` of face-identity-model warnings (analysis-web `SFACE_FP32.id`,
 * `sface-2021dec`; prd 3.16.3): faces are still used, only strangers are not told apart.
 * Checked before {@link FACE_ASSET}, which it would match too.
 */
const IDENTITY_ASSET = /^sface/i;

/**
 * `details.asset` of face-model warnings (analysis-web: `'faces'`, the detector
 * `blaze-face-full-range`, the landmarker `face-landmarker`); every other asset is the embedding.
 */
const FACE_ASSET = /face/i;

/** The model an `E_MODEL_LOAD_FAILED` warning is about. */
export function modelKindOf(error: AppError): 'identity' | 'faces' | 'embedding' {
  const asset = error.details?.['asset'];
  if (typeof asset !== 'string') return 'embedding';
  if (IDENTITY_ASSET.test(asset)) return 'identity';
  return FACE_ASSET.test(asset) ? 'faces' : 'embedding';
}

/** Dedupe key of a warning: one entry per code and message variant. */
export function warningKey(error: AppError): string {
  switch (error.code) {
    case 'E_MODEL_LOAD_FAILED':
      return `${error.code}:${modelKindOf(error)}`;
    case 'E_STORAGE_QUOTA':
      return `${error.code}:${String(error.details?.['reason'] ?? '')}`;
    default:
      return error.code;
  }
}

/**
 * A lazy screen chunk that failed to load (e.g. old hashed files gone after a redeploy) as
 * `E_INTERNAL` with `details.kind = 'chunk'`. React.lazy caches the rejection, so only a page
 * reload recovers (overrides are persisted and the analysis cache resumes the run).
 */
export function chunkLoadError(cause: unknown): AppError {
  return new AppError('E_INTERNAL', 'Screen chunk failed to load', {
    cause,
    details: { kind: 'chunk' },
  });
}

/** True for {@link chunkLoadError} errors (also after the error id was attached). */
export function isChunkLoadError(error: AppError): boolean {
  return error.code === 'E_INTERNAL' && error.details?.['kind'] === 'chunk';
}
