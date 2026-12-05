import { AppError, isAppError } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import { toExportError, withDetails } from '../src/errors';

describe('toExportError', () => {
  // prd 3.12.3: a dismissed picker is a user cancel
  it('maps a DOM AbortError to E_CANCELLED when abortIsCancel is set (dismissed picker)', () => {
    const error = toExportError(
      new DOMException('x', 'AbortError'),
      undefined,
      {},
      {
        abortIsCancel: true,
      },
    );

    expect(error.code).toBe('E_CANCELLED');
  });

  // prd 3.12.4: the browser aborting a write is a failure, not a user cancel
  it('maps a DOM AbortError to E_EXPORT_FAILED write_failed when the signal is not aborted', () => {
    const error = toExportError(new DOMException('x', 'AbortError'), new AbortController().signal);

    expect(error.code).toBe('E_EXPORT_FAILED');
    expect(error.details?.reason).toBe('write_failed');
  });

  // prd 3.12.3: after a user cancel every failure is reported as E_CANCELLED
  it('maps anything to E_CANCELLED when the signal is aborted', () => {
    const controller = new AbortController();
    controller.abort();

    expect(toExportError(new DOMException('x', 'QuotaExceededError'), controller.signal).code).toBe(
      'E_CANCELLED',
    );
  });

  // prd 3.12.4: the browser rejected a file name
  it('maps a file-system TypeError to E_EXPORT_FAILED write_failed', () => {
    const error = toExportError(new TypeError('bad name'), undefined, {}, { fileSystem: true });

    expect(error).toMatchObject({ code: 'E_EXPORT_FAILED', details: { reason: 'write_failed' } });
  });

  // prd §4 E_INTERNAL: a TypeError elsewhere is a bug, not a write failure
  it('maps a TypeError outside the file system to E_INTERNAL', () => {
    expect(toExportError(new TypeError('bug'), undefined).code).toBe('E_INTERNAL');
  });
});

// prd 3.12.3: the user is told where partially written files are (details.folderName)
describe('withDetails', () => {
  it('merges details and keeps code, message and cause when extending an error', () => {
    const cause = new Error('root');
    const error = new AppError('E_EXPORT_FAILED', 'm', { details: { reason: 'quota' }, cause });

    const extended = withDetails(error, { folderName: 'Trip (2)' });

    expect(isAppError(extended) && extended.code).toBe('E_EXPORT_FAILED');
    expect(extended.details).toEqual({ reason: 'quota', folderName: 'Trip (2)' });
    expect(extended.cause).toBe(cause);
    expect(extended.message).toBe('m');
  });
});
