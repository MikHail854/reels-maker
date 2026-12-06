/** Numbers of the embedding / zero-shot / aesthetic step (task T13). PRD numbers carry their reference. */

/** Zero-shot softmax logit scale (prd 3.3). */
export const ZERO_SHOT_LOGIT_SCALE = 100; // prd 3.3

/** Aesthetic mapping `clamp((s − 3) / 4, 0, 1)` of the LAION head score s ∈ [1, 10] (prd 3.5). */
export const AESTHETIC_SCORE_OFFSET = 3; // prd 3.5
/** See {@link AESTHETIC_SCORE_OFFSET}. */
export const AESTHETIC_SCORE_RANGE = 4; // prd 3.5

/**
 * ONNX Runtime Web WASM threads (planning §3: 4 threads; T3 spike: 11.1 img/s on 4 threads vs 5.6 on
 * 1). Clamped to `hardwareConcurrency`; 1 when the page is not cross-origin isolated (no
 * SharedArrayBuffer).
 */
export const EMBED_WASM_THREADS = 4;

/** Cache Storage bucket of model files; bump the suffix to drop every cached model. */
export const MODEL_CACHE_NAME = 'trip-pack-models-v1';

/**
 * Part size of model files served split (T22): Cloudflare Pages rejects files over 25 MiB, so larger
 * models ship as `<file>.part<i>` of 24 MiB. Keep in sync with `PART_BYTES` in
 * `tools/ml/install_app_models.py`.
 */
export const MODEL_PART_BYTES = 24 * 1024 * 1024;

// Embedding-validity self-check (T3 `spikes/ml/src/validity.ts`, docs/spikes/ml.md). Not PRD numbers.

/** p95 − p5 of the pair cosines below this = no spread (degenerate output). */
export const MIN_COS_SPREAD = 0.05;
/** Median pair cosine above this = every image embeds the same (degenerate output). */
export const MAX_MEDIAN_PAIR_COS = 0.98;
/** Fraction of duplicate vectors (rounded to 4 decimals) above this = constant output. */
export const MAX_IDENTICAL_FRACTION = 0.2;
/**
 * Known-answer probes: minimum cosine of each probe embedding to its Python reference
 * (`packages/assets/ml/selfcheck.json`). T3: WASM int8 vs Python int8 0.987–0.994; the broken
 * WebGPU EP gave 0.23–0.49, so 0.95 separates a working runtime from a broken one.
 */
export const MIN_PROBE_REFERENCE_COS = 0.95;
/** Pair-cosine sample of {@link checkEmbeddingValidity} on large sets (seeded, deterministic). */
export const VALIDITY_PAIR_SAMPLE = 3000;
