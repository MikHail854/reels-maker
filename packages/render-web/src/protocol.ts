import {
  type LutId,
  type SerializedAppError,
  lookSchema,
  slideColorSchema,
  slideSchema,
} from '@trip-pack/core';
import { z } from 'zod';

/** URL of each look LUT file (`@trip-pack/assets/luts/<id>.cube`, resolved by the app bundler). */
export type LutUrls = Readonly<Record<LutId, string>>;

/** Result kind of a render request. */
export const RENDER_OUTPUTS = ['bitmap', 'jpeg'] as const;

/** Result kind of a render request: preview bitmap or export JPEG. */
export type RenderOutput = (typeof RENDER_OUTPUTS)[number];

const sizeSchema = z.object({
  widthPx: z.number().int().positive(),
  heightPx: z.number().int().positive(),
});

const lutUrlsSchema = z.object({
  warm: z.string().min(1),
  cinematic: z.string().min(1),
  film: z.string().min(1),
});

// Globals are read lazily (inside the predicate), so importing this module in Node — where
// ImageBitmap does not exist — does not throw.
const imageBitmapSchema = z.custom<ImageBitmap>(
  (v) => typeof ImageBitmap !== 'undefined' && v instanceof ImageBitmap,
  { message: 'Expected an ImageBitmap' },
);
const blobSchema = z.custom<Blob>((v) => typeof Blob !== 'undefined' && v instanceof Blob, {
  message: 'Expected a Blob',
});

/** Messages main thread → renderer worker (validated in the worker). */
export const workerRequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('init'), lutUrls: lutUrlsSchema }),
  z.object({
    type: z.literal('render'),
    id: z.number().int(),
    slide: slideSchema,
    look: lookSchema,
    size: sizeSchema,
    output: z.enum(RENDER_OUTPUTS),
    bitmap: imageBitmapSchema,
  }),
  /** Full-frame photo with a colour, always an ImageBitmap (slide viewer, prd 3.20.7). */
  z.object({
    type: z.literal('renderAdjusted'),
    id: z.number().int(),
    color: slideColorSchema,
    look: lookSchema,
    size: sizeSchema,
    bitmap: imageBitmapSchema,
  }),
  /** Aborts render `id` in the worker: skipped while queued, its result dropped otherwise. */
  z.object({ type: z.literal('cancel'), id: z.number().int() }),
  z.object({ type: z.literal('dispose') }),
]);

/** Deeply readonly view of a message; transferables and functions are kept as they are. */
type Immutable<T> = T extends ImageBitmap | Blob | ((...args: never[]) => unknown)
  ? T
  : T extends object
    ? { readonly [K in keyof T]: Immutable<T[K]> }
    : T;

/** Main thread → worker message (derived from {@link workerRequestSchema}). */
export type WorkerRequest = Immutable<z.output<typeof workerRequestSchema>>;

/** Worker → main thread message. */
export type WorkerResponse =
  | { readonly type: 'rendered'; readonly id: number; readonly result: ImageBitmap | Blob }
  | { readonly type: 'failed'; readonly id: number; readonly error: SerializedAppError };

/** Shape check of worker responses on the main thread (the error payload is checked separately). */
export const workerResponseSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('rendered'),
    id: z.number().int(),
    result: z.union([imageBitmapSchema, blobSchema]),
  }),
  z.object({ type: z.literal('failed'), id: z.number().int(), error: z.unknown() }),
]);
