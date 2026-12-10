/**
 * Carousel scene for captions (prd 3.22.8.4): zero-shot over the slides' cached CLIP embeddings
 * with an injected scene prompt matrix (core does not import `@trip-pack/assets`).
 */
import {
  SCENE_FOOD_MIN_ARGMAX_SHARE,
  SCENE_MIN_ARGMAX_SHARE,
  SCENE_MIN_MEAN,
  SCENE_NIGHT_FROM_HOUR,
  SCENE_NIGHT_TO_HOUR,
} from '../constants';

/** Carousel scenes (prd 3.22.8.4); same ids as `ml/scenes.json` `sceneLabels`. */
export const CAPTION_SCENE_LABELS = [
  'sea',
  'mountains',
  'oldtown',
  'street',
  'nature',
  'food',
  'night',
  'snow',
] as const;
/** One carousel scene label (prd 3.22.8.4). */
export type SceneLabel = (typeof CAPTION_SCENE_LABELS)[number];
/** Scene of a carousel: a label, or `any` when no label is confident (prd 3.22.8.4). */
export type CaptionScene = SceneLabel | 'any';

/**
 * Injected scene prompt matrix (prd 3.22.8.4). `embeddings` holds one L2-normalised row per label,
 * aligned with `labels`: either rows (`number[][]`) or a row-major flat `Float32Array`
 * (`labels.length × D`). `logitScale` multiplies cosines before the softmax (100 for CLIP).
 */
export type SceneModel = {
  readonly labels: ReadonlyArray<SceneLabel>;
  readonly embeddings: Float32Array | ReadonlyArray<ReadonlyArray<number>>;
  readonly logitScale: number;
};

function row(model: SceneModel, index: number, dim: number): ArrayLike<number> {
  const { embeddings } = model;
  if (embeddings instanceof Float32Array) {
    return embeddings.subarray(index * dim, (index + 1) * dim);
  }
  return embeddings[index] ?? [];
}

/**
 * Per-slide scene probabilities `softmax(logitScale · e · Pᵀ)` (prd 3.22.8.4), aligned with
 * `model.labels`; `null` when a prompt row's dimension differs from the embedding (a model
 * mismatch — the slide is skipped like one without an embedding).
 *
 * @param embedding L2-normalised image embedding
 */
export function sceneProbabilities(
  embedding: Float32Array,
  model: SceneModel,
): ReadonlyArray<number> | null {
  const dim = embedding.length;
  const logits: number[] = [];
  for (let i = 0; i < model.labels.length; i += 1) {
    const p = row(model, i, dim);
    if (p.length !== dim) return null;
    let dot = 0;
    for (let k = 0; k < dim; k += 1) dot += (embedding[k] ?? 0) * (p[k] ?? 0);
    logits.push(model.logitScale * dot);
  }
  const max = Math.max(...logits);
  const exps = logits.map((l) => Math.exp(l - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((e) => e / sum);
}

function argmax(values: ReadonlyArray<number>): number {
  let best = 0;
  values.forEach((v, i) => {
    if (v > (values[best] ?? Number.NEGATIVE_INFINITY)) best = i;
  });
  return best;
}

/** True when a local hour is in the `night` window 19–5 (prd 3.22.8.4). */
export function isNightHour(hour: number): boolean {
  return hour >= SCENE_NIGHT_FROM_HOUR || hour <= SCENE_NIGHT_TO_HOUR;
}

/** Raw zero-shot winner of a carousel before the scene thresholds (prd 3.22.8.4). */
export type CarouselSceneDetail = {
  /** Label with the highest mean probability over the slides. */
  readonly best: SceneLabel;
  /** Its mean probability (0..1). */
  readonly mean: number;
  /** Share of the usable slides whose own argmax is `best` (0..1). */
  readonly argmaxShare: number;
  /** Slides with a usable embedding (`null` and other-dimension embeddings are skipped). */
  readonly slides: number;
};

/**
 * Raw zero-shot winner over the slide embeddings (prd 3.22.8.4): per-slide probabilities
 * ({@link sceneProbabilities}) averaged over the usable slides; `best` = argmax of the mean.
 * `null` without a model, labels or a usable slide. No thresholds applied (see {@link carouselScene}).
 *
 * @param embeddings slide embeddings in slide order (cover first)
 */
export function carouselSceneDetail(
  embeddings: ReadonlyArray<Float32Array | null>,
  model: SceneModel | null,
): CarouselSceneDetail | null {
  if (model === null || model.labels.length === 0) return null;
  const perSlide = embeddings.flatMap((e) => {
    const probs = e === null ? null : sceneProbabilities(e, model);
    return probs === null ? [] : [probs];
  });
  if (perSlide.length === 0) return null;
  const mean = model.labels.map(
    (_, i) => perSlide.reduce((sum, p) => sum + (p[i] ?? 0), 0) / perSlide.length,
  );
  const best = argmax(mean);
  const label = model.labels[best];
  if (label === undefined) return null;
  const wins = perSlide.filter((p) => argmax(p) === best).length;
  return {
    best: label,
    mean: mean[best] ?? 0,
    argmaxShare: wins / perSlide.length,
    slides: perSlide.length,
  };
}

/** Minimum argmax share of a label: {@link SCENE_FOOD_MIN_ARGMAX_SHARE} for `food` (prd 3.22.8.7.3). */
function minArgmaxShare(label: SceneLabel): number {
  return label === 'food' ? SCENE_FOOD_MIN_ARGMAX_SHARE : SCENE_MIN_ARGMAX_SHARE;
}

/**
 * Scene of a carousel (prd 3.22.8.4, 3.22.8.7.3): the raw winner of {@link carouselSceneDetail}
 * if its mean ≥ {@link SCENE_MIN_MEAN} and it is the per-slide argmax on ≥
 * {@link SCENE_MIN_ARGMAX_SHARE} of the usable slides (`food`: ≥ {@link SCENE_FOOD_MIN_ARGMAX_SHARE}),
 * else `any`. `night` additionally needs the cover's local hour in 19–5, else `any`. No usable
 * slide or no model → `any`.
 *
 * @param embeddings slide embeddings in slide order (cover first)
 * @param coverHour local wall-clock hour (0–23) of the cover
 */
export function carouselScene(
  embeddings: ReadonlyArray<Float32Array | null>,
  coverHour: number,
  model: SceneModel | null,
): CaptionScene {
  const detail = carouselSceneDetail(embeddings, model);
  if (detail === null) return 'any';
  const { best, mean, argmaxShare } = detail;
  if (mean < SCENE_MIN_MEAN || argmaxShare < minArgmaxShare(best)) return 'any';
  if (best === 'night' && !isNightHour(coverHour)) return 'any';
  return best;
}
