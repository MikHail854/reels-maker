/**
 * Caption assets for the app (prd 3.22.8): the Russian phrase bank and the scene prompt matrix,
 * lazily loaded from `@trip-pack/assets` and shaped for `@trip-pack/core` (`captionContext`,
 * `generateCaption`). Used by the debug caption dump (eval, T59); reusable by the caption row (T63).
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
  captionContext,
  type CaptionContext,
  type OffsetResolver,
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
 * Loads the phrase bank and the scene matrix (both memoized by `@trip-pack/assets`). A failed scene
 * matrix degrades to `sceneModel: null` (scene `any`, prd 3.22.8.4); a failed bank rejects (the
 * committed bank is validated by the assets test, so that is a build defect).
 */
export async function loadCaptionAssets(): Promise<CaptionAssets> {
  const [bank, sceneModel] = await Promise.all([
    loadCaptionBankRu(),
    loadScenesAsset().then(sceneModelOf, () => null),
  ]);
  return { bank, sceneModel };
}

/** Inputs of {@link carouselCaptionContext} that come from the trip session. */
export type CaptionSource = {
  /** The effective plan (after `applyOverrides`). */
  readonly plan: TripPlan;
  /** Trip items by id (`MediaItem` satisfies `CaptionItem`). */
  readonly items: ReadonlyMap<string, CaptionItem>;
  readonly offsetResolver: OffsetResolver;
};

/** Caption context of one carousel (prd 3.22.8); `null` when the key has no carousel. */
export function carouselCaptionContext(
  source: CaptionSource,
  key: string,
  sceneModel: SceneModel | null,
): CaptionContext | null {
  return captionContext({
    plan: source.plan,
    key,
    items: source.items,
    fallbackOffsetMin: source.offsetResolver,
    sceneModel,
  });
}
