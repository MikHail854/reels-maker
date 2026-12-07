import { AppError } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import { modelKindOf, warningKey } from './errorKinds';

function modelFailed(asset: string): AppError {
  return new AppError('E_MODEL_LOAD_FAILED', 'x', { details: { asset } });
}

describe('modelKindOf', () => {
  it.each([
    ['sface-2021dec', 'identity'], // prd 3.16.3: checked before the faces matcher
    ['faces', 'faces'],
    ['blaze-face-full-range', 'faces'],
    ['face-landmarker', 'faces'],
    ['clip-b32-openai', 'embedding'],
  ] as const)('classifies asset %s as %s', (asset, kind) => {
    expect(modelKindOf(modelFailed(asset))).toBe(kind);
  });

  it('treats a warning without an asset as the embedding', () => {
    expect(modelKindOf(new AppError('E_MODEL_LOAD_FAILED', 'x'))).toBe('embedding');
  });
});

describe('warningKey', () => {
  it('keeps an identity warning and a faces warning as two entries', () => {
    // prd 3.16.3: a later faces failure is not deduplicated into the identity warning
    expect(warningKey(modelFailed('sface-2021dec'))).toBe('E_MODEL_LOAD_FAILED:identity');
    expect(warningKey(modelFailed('faces'))).toBe('E_MODEL_LOAD_FAILED:faces');
  });
});
