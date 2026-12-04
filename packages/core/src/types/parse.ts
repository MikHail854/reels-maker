import type { z } from 'zod';

import { AppError } from './errors';

/** Result of a non-throwing parse: the validated value or an `E_INTERNAL` AppError. */
export type ParseResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: AppError };

/**
 * Validates `value` with `schema`. On failure returns `E_INTERNAL` (prd §4: invalid plan) with the
 * `ZodError` as `cause` and the first issue in `details` for logs.
 *
 * @param what diagnostic name of the validated contract, e.g. `"TripPlan"`
 */
export function safeParseWith<T>(
  schema: z.ZodType<T>,
  value: unknown,
  what: string,
): ParseResult<T> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return { ok: true, value: parsed.data };
  const first = parsed.error.issues[0];
  return {
    ok: false,
    error: new AppError('E_INTERNAL', `Invalid ${what}`, {
      cause: parsed.error,
      details: {
        contract: what,
        issueCount: parsed.error.issues.length,
        firstIssue: first === undefined ? null : `${first.path.join('.')}: ${first.message}`,
      },
    }),
  };
}

/**
 * Validates `value` with `schema` and returns it.
 *
 * @throws AppError `E_INTERNAL` with the `ZodError` as `cause` when `value` is invalid
 */
export function parseWith<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = safeParseWith(schema, value, what);
  if (!result.ok) throw result.error;
  return result.value;
}
