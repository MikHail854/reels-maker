import { z } from 'zod';

/** Every error code of the app (prd §4). UI messages are keyed by these codes in apps/web i18n. */
export const ERROR_CODES = [
  'E_UNSUPPORTED_BROWSER',
  'E_TOO_MANY_FILES',
  'E_FILE_TOO_LARGE',
  'E_DECODE_FAILED',
  'E_NO_VALID_MEDIA',
  'E_MODEL_LOAD_FAILED',
  'E_STORAGE_QUOTA',
  'E_OUT_OF_MEMORY',
  'E_EXPORT_FAILED',
  'E_CANCELLED',
  'E_INTERNAL',
] as const;

/** Error code from the PRD error table (prd §4). */
export type ErrorCode = (typeof ERROR_CODES)[number];

/**
 * How an error affects the run (prd §4):
 * - `blocking` — the current operation stops (for `E_EXPORT_FAILED`: the export only);
 * - `warning` — the run continues, possibly degraded;
 * - `item` — a single item is excluded, the run continues;
 * - `info` — not a failure (user cancel).
 */
export type ErrorSeverity = 'blocking' | 'warning' | 'item' | 'info';

/** Severity of each error code, prd §4. */
export const ERROR_SEVERITY: Readonly<Record<ErrorCode, ErrorSeverity>> = Object.freeze({
  E_UNSUPPORTED_BROWSER: 'blocking',
  E_TOO_MANY_FILES: 'warning', // extras dropped
  E_FILE_TOO_LARGE: 'item',
  E_DECODE_FAILED: 'item',
  E_NO_VALID_MEDIA: 'blocking',
  E_MODEL_LOAD_FAILED: 'warning', // degraded result
  E_STORAGE_QUOTA: 'warning',
  E_OUT_OF_MEMORY: 'blocking',
  E_EXPORT_FAILED: 'blocking', // blocking for the export only
  E_CANCELLED: 'info',
  E_INTERNAL: 'blocking',
});

/** Primitive detail value: survives structured clone and JSON. */
export type ErrorDetailValue = string | number | boolean | null;

/** Diagnostic, serializable details of an error (e.g. `{ fileName, limitBytes }`). Not user-facing. */
export type ErrorDetails = Readonly<Record<string, ErrorDetailValue>>;

/** Serialized cause: a nested AppError, a plain Error summary, or a primitive. */
export type SerializedErrorCause =
  SerializedAppError | { readonly name: string; readonly message: string } | ErrorDetailValue;

/** Plain-object form of an {@link AppError}; safe for `postMessage` and JSON. */
export type SerializedAppError = {
  readonly name: 'AppError';
  readonly code: ErrorCode;
  readonly message: string;
  readonly details?: ErrorDetails;
  readonly cause?: SerializedErrorCause;
};

/** Options of {@link AppError}. */
export type AppErrorOptions = {
  readonly details?: ErrorDetails;
  readonly cause?: unknown;
};

/**
 * The only error type thrown for expected failures (reels-conventions §3).
 * `message` is a diagnostic (English, for logs); user-facing text is chosen by the UI from `code`.
 * `severity` is derived from `code` (prd §4).
 *
 * For `E_INTERNAL` the app orchestrator (not core, which stays pure and has no id source) adds an
 * `errorId` to `details` and logs the error once with it; the UI shows that id (prd §4).
 */
export class AppError extends Error {
  override readonly name = 'AppError';
  readonly code: ErrorCode;
  readonly severity: ErrorSeverity;
  readonly details: ErrorDetails | undefined;

  constructor(code: ErrorCode, message: string = code, options: AppErrorOptions = {}) {
    super(message, 'cause' in options ? { cause: options.cause } : undefined);
    this.code = code;
    this.severity = ERROR_SEVERITY[code];
    this.details =
      options.details === undefined ? undefined : Object.freeze({ ...options.details });
  }

  /** JSON form, same as {@link serializeAppError}. */
  toJSON(): SerializedAppError {
    return serializeAppError(this);
  }
}

const detailValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

const serializedAppErrorSchema: z.ZodType<SerializedAppError> = z.lazy(() =>
  z.object({
    name: z.literal('AppError'),
    code: z.enum(ERROR_CODES),
    message: z.string(),
    details: z.record(z.string(), detailValueSchema).optional(),
    cause: z
      .union([
        serializedAppErrorSchema,
        z.object({ name: z.string(), message: z.string() }),
        detailValueSchema,
      ])
      .optional(),
  }),
) as z.ZodType<SerializedAppError>;

/**
 * Type guard for AppError instances, including ones created by a duplicated copy of this module
 * (checked by `name` + a known `code`). Errors crossing a worker boundary arrive as plain objects:
 * recognize them with {@link isSerializedAppError} and rebuild with {@link deserializeAppError}.
 */
export function isAppError(value: unknown): value is AppError {
  if (value instanceof AppError) return true;
  return (
    value instanceof Error &&
    value.name === 'AppError' &&
    (ERROR_CODES as ReadonlyArray<unknown>).includes((value as { code?: unknown }).code)
  );
}

/** Type guard for the plain-object form produced by {@link serializeAppError}. */
export function isSerializedAppError(value: unknown): value is SerializedAppError {
  return serializedAppErrorSchema.safeParse(value).success;
}

/** Max nested causes kept by {@link serializeAppError}; deeper (or cyclic) chains are cut. */
export const MAX_SERIALIZED_CAUSE_DEPTH = 8;

function serializeCause(cause: unknown, depth: number): SerializedErrorCause | undefined {
  if (depth >= MAX_SERIALIZED_CAUSE_DEPTH) return undefined;
  if (isAppError(cause)) return serializeWithDepth(cause, depth + 1);
  if (cause instanceof Error) return { name: cause.name, message: cause.message };
  if (cause === null || ['string', 'number', 'boolean'].includes(typeof cause)) {
    return cause as ErrorDetailValue;
  }
  return undefined; // non-serializable causes (objects, functions) are dropped
}

/**
 * Converts an AppError to a plain object that survives `postMessage` / JSON between workers.
 * The cause chain is kept for AppError/Error/primitive causes (other causes are dropped), up to
 * {@link MAX_SERIALIZED_CAUSE_DEPTH} nested causes, so cyclic chains cannot overflow the stack.
 */
export function serializeAppError(error: AppError): SerializedAppError {
  return serializeWithDepth(error, 0);
}

function serializeWithDepth(error: AppError, depth: number): SerializedAppError {
  const cause = serializeCause(error.cause, depth);
  return {
    name: 'AppError',
    code: error.code,
    message: error.message,
    ...(error.details === undefined ? {} : { details: { ...error.details } }),
    ...(cause === undefined ? {} : { cause }),
  };
}

function deserializeCause(cause: SerializedErrorCause): unknown {
  if (cause === null || typeof cause !== 'object') return cause;
  if ('code' in cause) return deserializeAppError(cause);
  const error = new Error(cause.message);
  error.name = cause.name;
  return error;
}

/**
 * Rebuilds an AppError from its serialized form ({@link serializeAppError}).
 * Anything else (e.g. a worker crash payload) is wrapped by {@link toAppError} into `E_INTERNAL`.
 */
export function deserializeAppError(value: unknown): AppError {
  const parsed = serializedAppErrorSchema.safeParse(value);
  if (!parsed.success) return toAppError(value);
  const { code, message, details, cause } = parsed.data;
  return new AppError(code, message, {
    ...(details === undefined ? {} : { details }),
    ...(cause === undefined ? {} : { cause: deserializeCause(cause) }),
  });
}

/**
 * Returns `value` if it already is an AppError, else wraps it into `E_INTERNAL` with
 * `cause = value` (reels-conventions §3: unexpected errors become E_INTERNAL).
 */
export function toAppError(value: unknown, message = 'Unexpected error'): AppError {
  if (isAppError(value)) return value;
  return new AppError('E_INTERNAL', message, { cause: value });
}
