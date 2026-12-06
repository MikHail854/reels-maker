import { AppError } from '@trip-pack/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { reportRunError, withItemErrorIds } from './errors';

afterEach(() => {
  vi.restoreAllMocks();
});

function silenceConsole() {
  return vi.spyOn(console, 'error').mockImplementation(() => undefined);
}

describe('reportRunError', () => {
  it('adds an error id and logs once when the error is E_INTERNAL (prd §4)', () => {
    const log = silenceConsole();

    const reported = reportRunError(new AppError('E_INTERNAL', 'bug'), 'trip run');

    expect(reported.code).toBe('E_INTERNAL');
    expect(reported.details?.errorId).toMatch(/^[0-9a-f]{8}$/);
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]?.[0])).toContain(String(reported.details?.errorId));
  });

  it('wraps a non-AppError into E_INTERNAL with the original as cause', () => {
    silenceConsole();
    const cause = new TypeError('x is undefined');

    const reported = reportRunError(cause, 'trip run');

    expect(reported.code).toBe('E_INTERNAL');
    expect(reported.cause).toBe(cause);
  });

  it('returns expected errors unchanged without logging when the code is not E_INTERNAL', () => {
    const log = silenceConsole();
    const cancelled = new AppError('E_CANCELLED');

    expect(reportRunError(cancelled, 'trip run')).toBe(cancelled);
    expect(log).not.toHaveBeenCalled();
  });

  it('never logs twice when the error already has an id', () => {
    const log = silenceConsole();
    const once = reportRunError(new AppError('E_INTERNAL', 'bug'), 'a');

    const twice = reportRunError(once, 'b');

    expect(twice).toBe(once);
    expect(log).toHaveBeenCalledTimes(1);
  });
});

describe('withItemErrorIds', () => {
  const internal = { itemId: 'a', error: new AppError('E_INTERNAL', 'bug') };
  const decode = { itemId: 'b', error: new AppError('E_DECODE_FAILED') };

  it('attaches an id without logging when the producer already logged (ingest, T5)', () => {
    const log = silenceConsole();

    const [first, second] = withItemErrorIds([internal, decode], true);

    expect(first?.error.details?.errorId).toBeTypeOf('string');
    expect(second).toEqual(decode);
    expect(log).not.toHaveBeenCalled();
  });

  it('attaches an id and logs once when the error was not logged yet (analysis)', () => {
    const log = silenceConsole();

    const [first] = withItemErrorIds([internal], false);

    expect(first?.error.details?.errorId).toBeTypeOf('string');
    expect(log).toHaveBeenCalledTimes(1);
  });
});
