/**
 * The app error boundary (reels-conventions §3, prd §4): unexpected failures become `E_INTERNAL`
 * with an error id in `details.errorId`, logged once (`console.error`) with that id; the UI shows
 * the id. Packages never add ids: core has no id source and packages do not know whether the
 * error was already logged.
 */
import { AppError, type ErrorDetails, isAppError } from '@trip-pack/core';
import type { ItemError } from '@trip-pack/media-web';

/** Short random error id shown to the user and printed in the console (prd §4). */
export function newErrorId(): string {
  return crypto.randomUUID().slice(0, 8);
}

function withDetails(error: AppError, details: ErrorDetails): AppError {
  return new AppError(error.code, error.message, {
    cause: error.cause,
    details: { ...error.details, ...details },
  });
}

/**
 * Normalizes a run-level failure for the UI: an AppError other than `E_INTERNAL` is returned as
 * is; `E_INTERNAL` (or any non-AppError, wrapped into `E_INTERNAL`) gets an error id and is logged
 * once. An error that already carries an id is returned unchanged (never logged twice).
 */
export function reportRunError(error: unknown, context: string): AppError {
  const appError = isAppError(error)
    ? error
    : new AppError('E_INTERNAL', `Unexpected failure: ${context}`, { cause: error });
  if (appError.code !== 'E_INTERNAL' || appError.details?.errorId !== undefined) return appError;
  const errorId = newErrorId();
  console.error(`[trip-pack] ${context} failed (error id ${errorId})`, appError);
  return withDetails(appError, { errorId });
}

/**
 * Gives every `E_INTERNAL` item error an error id. `alreadyLogged`: the producer logged it once
 * (media-web ingest does), so only the id is attached (T5 review); otherwise it is logged here,
 * once, with the id.
 */
export function withItemErrorIds(
  itemErrors: ReadonlyArray<ItemError>,
  alreadyLogged: boolean,
): ItemError[] {
  return itemErrors.map(({ itemId, error }) => {
    if (error.code !== 'E_INTERNAL' || error.details?.errorId !== undefined) {
      return { itemId, error };
    }
    const errorId = newErrorId();
    if (!alreadyLogged) {
      console.error(`[trip-pack] item ${itemId} failed (error id ${errorId})`, error);
    }
    return { itemId, error: withDetails(error, { errorId }) };
  });
}
