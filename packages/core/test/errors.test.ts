import { describe, expect, it } from 'vitest';

import {
  AppError,
  deserializeAppError,
  ERROR_CODES,
  type ErrorCode,
  type ErrorSeverity,
  isAppError,
  isSerializedAppError,
  MAX_SERIALIZED_CAUSE_DEPTH,
  serializeAppError,
  toAppError,
} from '../src/index';

/** prd §4 error table. */
const EXPECTED_SEVERITY: ReadonlyArray<readonly [ErrorCode, ErrorSeverity]> = [
  ['E_UNSUPPORTED_BROWSER', 'blocking'],
  ['E_TOO_MANY_FILES', 'warning'],
  ['E_FILE_TOO_LARGE', 'item'],
  ['E_DECODE_FAILED', 'item'],
  ['E_NO_VALID_MEDIA', 'blocking'],
  ['E_MODEL_LOAD_FAILED', 'warning'],
  ['E_STORAGE_QUOTA', 'warning'],
  ['E_OUT_OF_MEMORY', 'blocking'],
  ['E_EXPORT_FAILED', 'blocking'],
  ['E_CANCELLED', 'info'],
  ['E_INTERNAL', 'blocking'],
];

describe('AppError', () => {
  // prd §4
  it('defines exactly the PRD error codes when listing ERROR_CODES', () => {
    expect([...ERROR_CODES].sort()).toEqual(EXPECTED_SEVERITY.map(([code]) => code).sort());
  });

  // prd §4
  it.each(EXPECTED_SEVERITY)(
    'derives severity %s → %s when constructed with that code',
    (code, severity) => {
      expect(new AppError(code).severity).toBe(severity);
    },
  );

  it('uses the code as message when no message is given', () => {
    expect(new AppError('E_CANCELLED').message).toBe('E_CANCELLED');
  });

  it('keeps cause and frozen details when they are given', () => {
    const cause = new Error('disk full');

    const error = new AppError('E_EXPORT_FAILED', 'write failed', {
      cause,
      details: { fileName: 'a.jpg' },
    });

    expect(error.cause).toBe(cause);
    expect(error.details).toEqual({ fileName: 'a.jpg' });
    expect(Object.isFrozen(error.details)).toBe(true);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('AppError');
  });

  it('has no cause property when no cause is given', () => {
    expect('cause' in new AppError('E_INTERNAL')).toBe(false);
  });
});

describe('serializeAppError / deserializeAppError', () => {
  // prd §4: errors cross worker boundaries
  it('round-trips code, message, details and a nested cause chain when passed through structured clone', () => {
    const inner = new AppError('E_OUT_OF_MEMORY', 'decoder alloc', { details: { widthPx: 8000 } });
    const error = new AppError('E_DECODE_FAILED', 'heic decode', {
      details: { fileName: 'IMG_1.heic', retried: true, note: null },
      cause: inner,
    });

    const restored = deserializeAppError(structuredClone(serializeAppError(error)));

    expect(restored).toBeInstanceOf(AppError);
    expect(restored.code).toBe('E_DECODE_FAILED');
    expect(restored.severity).toBe('item');
    expect(restored.message).toBe('heic decode');
    expect(restored.details).toEqual({ fileName: 'IMG_1.heic', retried: true, note: null });
    const restoredCause = restored.cause as AppError;
    expect(restoredCause).toBeInstanceOf(AppError);
    expect(restoredCause.code).toBe('E_OUT_OF_MEMORY');
    expect(restoredCause.details).toEqual({ widthPx: 8000 });
  });

  // prd §4
  it('round-trips through JSON when serialized via toJSON', () => {
    const error = new AppError('E_STORAGE_QUOTA', 'quota', { cause: 'QuotaExceededError' });

    const restored = deserializeAppError(JSON.parse(JSON.stringify(error)));

    expect(restored.code).toBe('E_STORAGE_QUOTA');
    expect(restored.cause).toBe('QuotaExceededError');
  });

  // prd §4
  it.each([null, 42, false])('keeps a primitive cause when the cause is %s', (cause) => {
    const serialized = serializeAppError(new AppError('E_INTERNAL', 'x', { cause }));

    expect(serialized.cause).toBe(cause);
    expect(deserializeAppError(serialized).cause).toBe(cause);
  });

  // prd §4
  it('keeps name and message when the cause is a plain Error', () => {
    const cause = new TypeError('bad arg');

    const restored = deserializeAppError(
      serializeAppError(new AppError('E_INTERNAL', 'x', { cause })),
    );

    expect(restored.cause).toBeInstanceOf(Error);
    expect((restored.cause as Error).name).toBe('TypeError');
    expect((restored.cause as Error).message).toBe('bad arg');
  });

  // prd §4
  it('drops the cause when it is a non-serializable object', () => {
    const serialized = serializeAppError(new AppError('E_INTERNAL', 'x', { cause: { a: 1 } }));

    expect('cause' in serialized).toBe(false);
  });

  // prd §4
  it('cuts the cause chain at MAX_SERIALIZED_CAUSE_DEPTH when the chain is cyclic', () => {
    const a = new AppError('E_INTERNAL', 'a');
    const b = new AppError('E_INTERNAL', 'b', { cause: a });
    Object.defineProperty(a, 'cause', { value: b });

    const serialized = serializeAppError(a);

    let depth = 0;
    let cause: unknown = serialized.cause;
    while (isSerializedAppError(cause)) {
      depth += 1;
      cause = cause.cause;
    }
    expect(depth).toBe(MAX_SERIALIZED_CAUSE_DEPTH);
    expect(cause).toBeUndefined();
  });

  // prd §4 E_INTERNAL
  it('wraps the value into E_INTERNAL when it is not a serialized AppError', () => {
    const payload = { message: 'worker crashed' };

    const restored = deserializeAppError(payload);

    expect(restored.code).toBe('E_INTERNAL');
    expect(restored.cause).toBe(payload);
  });
});

describe('isAppError / isSerializedAppError', () => {
  // prd §4
  it('recognizes an AppError when given an instance', () => {
    expect(isAppError(new AppError('E_CANCELLED'))).toBe(true);
  });

  // prd §4
  it('recognizes an AppError when it comes from another module copy with a known code', () => {
    const foreign = Object.assign(new Error('x'), { name: 'AppError', code: 'E_CANCELLED' });

    expect(isAppError(foreign)).toBe(true);
  });

  // prd §4
  it.each([
    ['a plain Error', new Error('x')],
    ['a serialized AppError', serializeAppError(new AppError('E_CANCELLED'))],
    [
      'an Error named AppError with an unknown code',
      Object.assign(new Error('x'), { name: 'AppError', code: 'E_NOPE' }),
    ],
  ])('rejects the value when it is %s', (_label, value) => {
    expect(isAppError(value)).toBe(false);
  });

  // prd §4
  it('recognizes a serialized AppError when passed through structured clone', () => {
    const plain = structuredClone(serializeAppError(new AppError('E_TOO_MANY_FILES')));

    expect(isSerializedAppError(plain)).toBe(true);
  });

  // prd §4
  it('rejects a serialized object when its code is unknown', () => {
    expect(isSerializedAppError({ name: 'AppError', code: 'E_NOPE', message: '' })).toBe(false);
  });
});

describe('toAppError', () => {
  it('returns the same instance when given an AppError', () => {
    const error = new AppError('E_CANCELLED');

    expect(toAppError(error)).toBe(error);
  });

  // prd §4 E_INTERNAL
  it('wraps an unexpected error into E_INTERNAL with cause when given a plain Error', () => {
    const cause = new RangeError('boom');

    const error = toAppError(cause);

    expect(error.code).toBe('E_INTERNAL');
    expect(error.cause).toBe(cause);
  });
});
