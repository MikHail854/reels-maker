import { AppError } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import { checkGlError, contextLostError, isContextLostError } from '../src/gl/glUtil';

const NO_ERROR = 0;
const OUT_OF_MEMORY = 0x0505;
const INVALID_OPERATION = 0x0502;
const CONTEXT_LOST_WEBGL = 0x9242;

function fakeGl(error: number, lost = false) {
  return {
    NO_ERROR,
    OUT_OF_MEMORY,
    CONTEXT_LOST_WEBGL,
    getError: () => error,
    isContextLost: () => lost,
  } as const;
}

function caught(fn: () => void): AppError {
  try {
    fn();
  } catch (error) {
    if (error instanceof AppError) return error;
  }
  throw new Error('expected an AppError');
}

describe('checkGlError', () => {
  it('passes when the GL error flag is clear', () => {
    expect(() => checkGlError(fakeGl(NO_ERROR), 'render')).not.toThrow();
  });

  it('throws E_OUT_OF_MEMORY when GL reports OUT_OF_MEMORY', () => {
    // prd §4: allocation failure due to memory → E_OUT_OF_MEMORY
    const error = caught(() => checkGlError(fakeGl(OUT_OF_MEMORY), 'upload'));

    expect(error.code).toBe('E_OUT_OF_MEMORY');
    expect(error.details).toEqual({ stage: 'upload', glError: OUT_OF_MEMORY });
  });

  it('throws E_INTERNAL with the GL code when GL reports another error', () => {
    // prd §4: unexpected failures → E_INTERNAL
    const error = caught(() => checkGlError(fakeGl(INVALID_OPERATION), 'render'));

    expect(error.code).toBe('E_INTERNAL');
    expect(error.details?.glError).toBe(INVALID_OPERATION);
  });

  it('throws the context-lost error when GL reports CONTEXT_LOST_WEBGL', () => {
    // conventions §3: a context loss mid-render must be retryable, not a plain GL failure
    const error = caught(() => checkGlError(fakeGl(CONTEXT_LOST_WEBGL, true), 'upload'));

    expect(error.code).toBe('E_INTERNAL');
    expect(isContextLostError(error)).toBe(true);
  });

  it('throws the context-lost error when the context is lost and the error flag is clear', () => {
    const error = caught(() => checkGlError(fakeGl(NO_ERROR, true), 'render'));

    expect(isContextLostError(error)).toBe(true);
  });
});

describe('contextLostError', () => {
  it('is recognized by isContextLostError when created by contextLostError', () => {
    // prd §4: a lost context surfaces as E_INTERNAL
    const error = contextLostError();

    expect(error.code).toBe('E_INTERNAL');
    expect(isContextLostError(error)).toBe(true);
  });

  it('is not recognized by isContextLostError when another E_INTERNAL is given', () => {
    const error = new AppError('E_INTERNAL');

    expect(isContextLostError(error)).toBe(false);
  });
});
