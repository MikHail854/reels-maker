/**
 * Classification of run warnings for the UI (prd §4): which model an `E_MODEL_LOAD_FAILED` is
 * about, and a dedupe key per warning kind (the same warning may arrive more than once, e.g. a
 * storage warning from every cache open).
 */
import type { AppError } from '@trip-pack/core';

/**
 * `details.asset` of face-model warnings (analysis-web: `'faces'`, the detector
 * `blaze-face-full-range`, the landmarker `face-landmarker`); every other asset is the embedding.
 */
const FACE_ASSET = /face/i;

/** The model an `E_MODEL_LOAD_FAILED` warning is about. */
export function modelKindOf(error: AppError): 'faces' | 'embedding' {
  const asset = error.details?.['asset'];
  return typeof asset === 'string' && FACE_ASSET.test(asset) ? 'faces' : 'embedding';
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
