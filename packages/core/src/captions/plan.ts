/**
 * Captions of a whole plan (prd 3.22.8.7.2): no template is the default caption of two carousels
 * while unused candidates remain. Pure and deterministic for a given plan, overrides and seed.
 */
import { chapterStartWallResolver, publicationOrder } from '../plan/reviewGroups';
import type { OffsetResolver } from '../time/localWall';
import type { PlanOverrides, TripPlan } from '../types/plan';
import { type CaptionItem, captionContext } from './context';
import {
  type CaptionBank,
  type CaptionContext,
  captionCycle,
  fallbackCaption,
  type GeneratedCaption,
  variantIndex,
} from './generate';
import type { SceneModel } from './scene';

/** Input of {@link captionsForPlan}. */
export type PlanCaptionsInput = {
  /** The effective plan (after `applyOverrides`), so slides and covers are the user's. */
  readonly plan: TripPlan;
  /** User overrides: publication order, exclusions and `CarouselOverride.caption` (prd 3.22.8.1). */
  readonly overrides: PlanOverrides;
  /** Trip items by id (`MediaItem` satisfies {@link CaptionItem}). */
  readonly items: ReadonlyMap<string, CaptionItem>;
  /** Minutes east of UTC, or a resolver of the browser offset (prd 3.6.1). */
  readonly fallbackOffsetMin: number | OffsetResolver;
  /** Scene prompt matrix; `null` → scene `any` (prd 3.22.8.4). */
  readonly sceneModel: SceneModel | null;
  /** Phrase bank (prd 3.22.8.3). */
  readonly bank: CaptionBank;
};

/** Caption of one carousel within its plan (prd 3.22.8.1, 3.22.8.7.2). */
export type PlanCaption = {
  /** Carousel key: chapter id or `"summary"`. */
  readonly key: string;
  readonly context: CaptionContext;
  /** Candidates in variant order ({@link captionCycle}); empty → fallback only. */
  readonly cycle: ReadonlyArray<GeneratedCaption>;
  /** Index in `cycle` of the plan default (variant 0); 0 when `cycle` is empty. */
  readonly defaultIndex: number;
  /** Generated caption of `override.variant ?? 0`, continuing the cycle from the default. */
  readonly generated: GeneratedCaption;
  /** Displayed text: the user's `text` if present, else `generated.text` (prd 3.22.8.1). */
  readonly text: string;
  /** True when `text` is the user's edit. */
  readonly edited: boolean;
};

/** Captions of a plan, in publication order (summary first, prd 3.22.6.6). */
export type PlanCaptions = {
  readonly entries: ReadonlyArray<PlanCaption>;
  readonly byKey: ReadonlyMap<string, PlanCaption>;
};

/**
 * Index of the plan default in a cycle (prd 3.22.8.7.2): the first candidate (variant order)
 * whose template is not yet the default of an earlier carousel; all used (or none) → 0.
 */
function defaultIndexOf(
  cycle: ReadonlyArray<GeneratedCaption>,
  usedTemplates: ReadonlySet<string | null>,
): number {
  // Cycle entries always come from bank templates (`templateId` non-null); only the fallback has none.
  const index = cycle.findIndex((c) => !usedTemplates.has(c.templateId));
  return index < 0 ? 0 : index;
}

/**
 * Generated caption `variant` of a plan caption (prd 3.22.8.7.2): `variant` steps through the same
 * cycle as `pickCaption`, starting at the plan default — variant 0 is the default, v > 0 continues
 * from it and wraps. No candidate → the fallback caption (prd 3.22.8.5).
 *
 * @param variant int ≥ 0 (`CarouselOverride.caption.variant`); negatives/fractions are clamped
 */
export function planCaptionVariant(
  caption: Pick<PlanCaption, 'context' | 'cycle' | 'defaultIndex'>,
  variant: number,
): GeneratedCaption {
  const { cycle, defaultIndex } = caption;
  const picked = cycle[(defaultIndex + variantIndex(variant)) % Math.max(1, cycle.length)];
  return picked ?? { text: fallbackCaption(caption.context), templateId: null };
}

/**
 * Captions of every carousel of a plan (prd 3.22.8.1, 3.22.8.7.2). Walks the carousels in
 * publication order (`publicationOrder`, summary first) and gives each, as its default (variant
 * 0), the first candidate of its cycle whose template is not the default of an earlier carousel;
 * when every candidate is taken, the plain variant 0 is reused. Only defaults reserve templates —
 * the user's variants and edited texts never change other carousels' captions. Carousels excluded
 * from save still get a caption and take part in the walk at their position, so toggling «Не
 * сохранять» does not reshuffle the others. The displayed text honours `CarouselOverride.caption`:
 * `text` if present, else the generated caption of `variant ?? 0` (see {@link planCaptionVariant}).
 */
export function captionsForPlan(input: PlanCaptionsInput): PlanCaptions {
  const { plan, overrides, items, fallbackOffsetMin, sceneModel, bank } = input;
  const order = publicationOrder(
    plan,
    overrides,
    chapterStartWallResolver(items, fallbackOffsetMin),
  );
  const usedTemplates = new Set<string | null>();
  const entries = order.flatMap(({ key }): PlanCaption[] => {
    const context = captionContext({ plan, key, items, fallbackOffsetMin, sceneModel });
    if (context === null) return [];
    const cycle = captionCycle(context, bank);
    const defaultIndex = defaultIndexOf(cycle, usedTemplates);
    const defaultTemplate = cycle[defaultIndex]?.templateId ?? null;
    if (defaultTemplate !== null) usedTemplates.add(defaultTemplate);
    const override = overrides.carousels[key]?.caption;
    const generated = planCaptionVariant({ context, cycle, defaultIndex }, override?.variant ?? 0);
    const userText = override?.text;
    return [
      {
        key,
        context,
        cycle,
        defaultIndex,
        generated,
        text: userText ?? generated.text,
        edited: userText !== undefined,
      },
    ];
  });
  return { entries, byKey: new Map(entries.map((e) => [e.key, e])) };
}

/**
 * Displayed caption of one carousel (prd 3.22.8.1, 3.22.8.7.2) from {@link captionsForPlan}:
 * `null` when the key has no carousel.
 */
export function planCaptionText(captions: PlanCaptions, key: string): string | null {
  return captions.byKey.get(key)?.text ?? null;
}
