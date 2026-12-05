import { AppError, type ErrorDetails, isAppError, toAppError } from '@trip-pack/core';

/**
 * Value of `details.reason` of an `E_EXPORT_FAILED` (prd 3.12.4). Diagnostic, not user-facing:
 * - `permission` — the browser denied access to the target directory;
 * - `quota` — the disk / storage quota is full;
 * - `not_found` — the target directory vanished during the export;
 * - `file_exists` — a file with the target name already exists (never overwritten, prd 3.12.6);
 * - `name_conflict` — a file/folder of the other kind blocks the path;
 * - `source_unreadable` — an original changed or vanished after picking;
 * - `decode_failed` — a slide source could not be decoded;
 * - `webgl_context_lost` — the renderer lost its WebGL context twice;
 * - `no_directory_api` — `showDirectoryPicker` is not available;
 * - `name_exhausted` — no free ` (n)` suffix for the trip folder;
 * - `write_failed` — any other write/encode failure.
 */
export type ExportFailureReason =
  | 'permission'
  | 'quota'
  | 'not_found'
  | 'file_exists'
  | 'name_conflict'
  | 'source_unreadable'
  | 'decode_failed'
  | 'webgl_context_lost'
  | 'no_directory_api'
  | 'name_exhausted'
  | 'write_failed';

/** `details.reason` of the renderer's lost-context error (render-web `CONTEXT_LOST_REASON`). */
const RENDERER_CONTEXT_LOST_REASON = 'webgl_context_lost';

const DOM_REASONS: Readonly<Record<string, ExportFailureReason>> = {
  NotAllowedError: 'permission',
  SecurityError: 'permission',
  QuotaExceededError: 'quota',
  NotFoundError: 'not_found',
  TypeMismatchError: 'name_conflict',
  NotReadableError: 'source_unreadable',
};

/** `E_CANCELLED` of the export (prd 3.12.3). */
export function cancelledError(): AppError {
  return new AppError('E_CANCELLED', 'Export cancelled');
}

/** Throws `E_CANCELLED` when `signal` is aborted. */
export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw cancelledError();
}

/** A copy of `error` with `extra` merged into its details (code, message and cause kept). */
export function withDetails(error: AppError, extra: ErrorDetails): AppError {
  return new AppError(error.code, error.message, {
    details: { ...error.details, ...extra },
    ...(error.cause === undefined ? {} : { cause: error.cause }),
  });
}

/** `E_EXPORT_FAILED` with `details.reason` (prd 3.12.4). */
export function exportFailed(
  reason: ExportFailureReason,
  message: string,
  details: ErrorDetails = {},
  cause?: unknown,
): AppError {
  return new AppError('E_EXPORT_FAILED', message, {
    details: { ...details, reason },
    ...(cause === undefined ? {} : { cause }),
  });
}

function isDomException(error: unknown): error is DOMException {
  return error instanceof DOMException;
}

function fromAppError(error: AppError, details: ErrorDetails): AppError {
  if (error.code === 'E_INTERNAL' && error.details?.reason === RENDERER_CONTEXT_LOST_REASON) {
    return exportFailed('webgl_context_lost', 'Renderer lost its WebGL context', details, error);
  }
  if (error.code === 'E_DECODE_FAILED') {
    return exportFailed('decode_failed', 'Slide source could not be decoded', details, error);
  }
  return error;
}

/** Options of {@link toExportError}. */
export type ToExportErrorOptions = {
  /**
   * Treat a DOM `AbortError` as a user cancel (`E_CANCELLED`). Only for the directory picker, where
   * it means "dialog dismissed"; on the write path the browser aborting a write is a failure.
   */
  readonly abortIsCancel?: boolean;
  /**
   * The error comes from a File System Access call: a `TypeError` there means the browser rejected
   * a name (→ `E_EXPORT_FAILED` `write_failed`), not a bug.
   */
  readonly fileSystem?: boolean;
};

/**
 * Maps any failure during export to an AppError (reels-conventions §3, prd 3.12.3–3.12.4):
 * - `signal` aborted → `E_CANCELLED` (a real user cancel);
 * - DOM `AbortError` → `E_CANCELLED` only with `abortIsCancel` (dismissed picker), else
 *   `E_EXPORT_FAILED` `write_failed`;
 * - renderer lost context / slide decode failure → `E_EXPORT_FAILED`;
 * - other AppErrors pass through (`E_OUT_OF_MEMORY`, `E_INTERNAL`, …);
 * - DOM write/permission errors → `E_EXPORT_FAILED` with a {@link ExportFailureReason};
 * - `TypeError` with `fileSystem` (File System Access rejects an invalid name) → `E_EXPORT_FAILED` `write_failed`;
 * - anything else → `E_INTERNAL` (unexpected).
 *
 * @param details diagnostic context (e.g. `{ path, itemId }`) added to `E_EXPORT_FAILED`
 */
export function toExportError(
  error: unknown,
  signal: AbortSignal | undefined,
  details: ErrorDetails = {},
  options: ToExportErrorOptions = {},
): AppError {
  if (signal?.aborted === true) return cancelledError();
  if (isAppError(error)) return fromAppError(error, details);
  if (isDomException(error)) {
    if (error.name === 'AbortError') {
      if (options.abortIsCancel === true) return cancelledError();
      return exportFailed('write_failed', 'Write aborted by the browser', details, error);
    }
    const reason = DOM_REASONS[error.name] ?? 'write_failed';
    return exportFailed(reason, `Export failed: ${error.name}`, details, error);
  }
  if (options.fileSystem === true && error instanceof TypeError) {
    return exportFailed('write_failed', `Export failed: ${error.message}`, details, error);
  }
  return toAppError(error, 'Unexpected export error');
}
