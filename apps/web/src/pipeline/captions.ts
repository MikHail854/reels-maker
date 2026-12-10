/**
 * Caption source of the app (prd 3.22.8): the Russian phrase bank and the scene prompt matrix,
 * lazily loaded from `@trip-pack/assets` and shaped for `@trip-pack/core`, and {@link tripCaptions}
 * — the one function the UI and the debug dump take captions from. An AI caption source (prd
 * 3.23, parked) plugs in behind {@link tripCaptions}.
 */
import {
  type CaptionBank,
  loadCaptionBankRu,
  loadScenesAsset,
  type ScenesAsset,
} from '@trip-pack/assets';
import {
  CAPTION_SCENE_LABELS,
  type CaptionItem,
  captionsForPlan,
  type OffsetResolver,
  type PlanCaptions,
  type PlanOverrides,
  type SceneModel,
  type TripPlan,
} from '@trip-pack/core';

/** Everything caption generation needs besides the plan (prd 3.22.8.3, 3.22.8.4). */
export type CaptionAssets = {
  readonly bank: CaptionBank;
  /** `null` when the scene matrix could not be loaded: every carousel gets scene `any`. */
  readonly sceneModel: SceneModel | null;
};

/** Scene model of the `ml/scenes.json` asset, rows in `CAPTION_SCENE_LABELS` order (prd 3.22.8.4). */
export function sceneModelOf(asset: ScenesAsset): SceneModel {
  return {
    labels: CAPTION_SCENE_LABELS,
    embeddings: CAPTION_SCENE_LABELS.map((label) => asset.sceneEmbeddings[label]),
    logitScale: asset.logitScale,
  };
}

/**
 * Loads the phrase bank and the scene matrix (both memoized by `@trip-pack/assets`, a rejection
 * included). A failed scene matrix degrades to `sceneModel: null` (scene `any`, prd 3.22.8.4); a
 * failed bank rejects (the committed bank is validated by the assets test, so that is a build
 * defect or a failed chunk load).
 */
export async function loadCaptionAssets(): Promise<CaptionAssets> {
  const [bank, sceneModel] = await Promise.all([
    loadCaptionBankRu(),
    loadScenesAsset().then(sceneModelOf, () => null),
  ]);
  return { bank, sceneModel };
}

/** Trip-session inputs of {@link tripCaptions}. */
export type CaptionSource = {
  /** The effective plan (after `applyOverrides`). */
  readonly plan: TripPlan;
  /** User overrides: publication order, exclusions, `CarouselOverride.caption` (prd 3.22.8.1). */
  readonly overrides: PlanOverrides;
  /** Trip items by id (`MediaItem` satisfies `CaptionItem`). */
  readonly items: ReadonlyMap<string, CaptionItem>;
  readonly offsetResolver: OffsetResolver;
};

/**
 * Captions of every carousel of the effective plan (prd 3.22.8.1, 3.22.8.7.2): today the phrase
 * bank via core `captionsForPlan` (no repeated default within the plan; the user's `text` or
 * `variant` honoured). The single caption source of the app — callers compute it once per plan and
 * overrides, never per row.
 */
export function tripCaptions(source: CaptionSource, assets: CaptionAssets): PlanCaptions {
  return captionsForPlan({
    plan: source.plan,
    overrides: source.overrides,
    items: source.items,
    fallbackOffsetMin: source.offsetResolver,
    sceneModel: assets.sceneModel,
    bank: assets.bank,
  });
}
