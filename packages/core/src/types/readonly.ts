/**
 * Immutable view of a zod-inferred data shape (objects, arrays and tuples, recursively).
 * Core data is immutable (reels-conventions §2); schemas infer mutable types, so public types wrap them.
 */
export type DeepReadonly<T> = T extends object
  ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
  : T;
