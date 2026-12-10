/**
 * Caption generation (prd 3.22.8.5): pure and deterministic — candidates from the injected phrase
 * bank, ranked into tiers, picked by a string hash of the carousel key and the plan seed plus the
 * variant; no RNG state, no clock.
 */
import type { CaptionOverride } from '../types/plan';
import type { CaptionScene } from './scene';
import {
  type CaptionDayPart,
  captionDayPart,
  type CaptionSlot,
  fillSlots,
  formatCaptionDate,
  formatCaptionDays,
  formatDayPart,
  wallHour,
} from './slots';
import { isCaptionStyleValid } from './styleRules';

/** Carousel kind a template is written for (prd 3.22.8.3). */
export type CaptionKind = 'chapter' | 'summary';

/**
 * One phrase-bank template (prd 3.22.8.3); structurally satisfied by `@trip-pack/assets`
 * `CaptionTemplate`, which the app injects.
 */
export type CaptionTemplate = {
  readonly id: string;
  readonly text: string;
  readonly kind: CaptionKind;
  readonly scene: CaptionScene;
  readonly dayPart: CaptionDayPart | 'any';
  /** Slots used in `text`. */
  readonly needs: ReadonlyArray<CaptionSlot>;
  /** true → only for carousels with a people slide (prd 3.22.8.2). */
  readonly people: boolean;
  /** Summary only: minimum trip length in days. */
  readonly minDays?: number | undefined;
};

/** Phrase bank (prd 3.22.8.3), e.g. the parsed `captions/ru.json`. */
export type CaptionBank = { readonly templates: ReadonlyArray<CaptionTemplate> };

/** Everything caption generation needs about one carousel (built by `captionContext`). */
export type CaptionContext = {
  /** Carousel key: chapter id or `"summary"`. */
  readonly key: string;
  /** Plan seed (prd 2.1), part of the variant hash. */
  readonly seed: number;
  readonly kind: CaptionKind;
  readonly scene: CaptionScene;
  /** People condition of prd 3.22.8.2 (faces ≥ 1 on ≥ 2 slides). */
  readonly people: boolean;
  /** Local wall time of the cover (`toLocalWallMs`). */
  readonly coverWallMs: number;
  /** Place name (nominative) or `null`: no `{place}` templates then. */
  readonly place: string | null;
  /** Trip length in calendar days (≥ 1); computed for the summary only, 1 for chapters (only summary templates use `{days}`/`minDays`). */
  readonly tripDays: number;
};

/** A generated caption and the template it came from (`null` = fallback). */
export type GeneratedCaption = { readonly text: string; readonly templateId: string | null };

/** FNV-1a 32-bit hash of a string's UTF-16 code units (unsigned). */
export function fnv1a32(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Available slot values of a context (prd 3.22.8.3); `{days}` only for the summary. */
export function captionSlotValues(
  ctx: CaptionContext,
): Readonly<Partial<Record<CaptionSlot, string>>> {
  const hour = wallHour(ctx.coverWallMs);
  return {
    ...(ctx.place === null ? {} : { place: ctx.place }),
    dayPart: formatDayPart(hour),
    date: formatCaptionDate(ctx.coverWallMs),
    ...(ctx.kind === 'summary' ? { days: formatCaptionDays(ctx.tripDays) } : {}),
  };
}

function isEligible(
  t: CaptionTemplate,
  ctx: CaptionContext,
  dayPart: CaptionDayPart,
  values: Readonly<Partial<Record<CaptionSlot, string>>>,
): boolean {
  return (
    t.kind === ctx.kind &&
    t.needs.every((slot) => values[slot] !== undefined) &&
    (!t.people || ctx.people) &&
    (t.minDays === undefined || ctx.tripDays >= t.minDays) &&
    (t.scene === 'any' || t.scene === ctx.scene) &&
    (t.dayPart === 'any' || t.dayPart === dayPart)
  );
}

/** Tier of an eligible template: 0 exact scene + dayPart, 1 exact scene, 2 exact dayPart, 3 any. */
function tierOf(t: CaptionTemplate): number {
  return (t.scene === 'any' ? 2 : 0) + (t.dayPart === 'any' ? 1 : 0);
}

/**
 * Valid filled candidates grouped into tiers (prd 3.22.8.5): templates of the carousel's kind whose
 * needs are available, whose people/minDays/scene/dayPart tags match (exact or `any`), and whose
 * filled text passes the style rules (prd 3.22.8.2). Tiers: exact scene first, then exact dayPart;
 * bank order within a tier; empty tiers dropped.
 */
export function captionCandidateTiers(
  ctx: CaptionContext,
  bank: CaptionBank,
): ReadonlyArray<ReadonlyArray<GeneratedCaption>> {
  const values = captionSlotValues(ctx);
  const dayPart = captionDayPart(wallHour(ctx.coverWallMs));
  const tiers: GeneratedCaption[][] = [[], [], [], []];
  for (const t of bank.templates) {
    if (!isEligible(t, ctx, dayPart, values)) continue;
    const text = fillSlots(t.text, values);
    if (text === null || !isCaptionStyleValid(text, { people: ctx.people })) continue;
    tiers[tierOf(t)]?.push({ text, templateId: t.id });
  }
  return tiers.filter((tier) => tier.length > 0);
}

/**
 * Fallback caption (prd 3.22.8.5): «📍 {place}, {date}» with a place, else «📷 {date}». Exempt from
 * the 40–140 length rule (it is short by design); the other style rules hold.
 */
export function fallbackCaption(ctx: CaptionContext): string {
  const date = formatCaptionDate(ctx.coverWallMs);
  return ctx.place === null ? `📷 ${date}` : `📍 ${ctx.place}, ${date}`;
}

/**
 * Candidates of a context in variant order (prd 3.22.8.5): with `h = fnv1a32(key + seed)`, the
 * tiers in order, each rotated to start at `h mod n` (n = tier size). Variant v is element
 * `v mod length` (a cycle over all candidates); empty → only the fallback is possible.
 */
export function captionCycle(
  ctx: CaptionContext,
  bank: CaptionBank,
): ReadonlyArray<GeneratedCaption> {
  const hash = fnv1a32(`${ctx.key}${ctx.seed}`);
  return captionCandidateTiers(ctx, bank).flatMap((tier) =>
    tier.flatMap((_, i) => tier[(hash + i) % tier.length] ?? []),
  );
}

/** Index ≥ 0 of a variant number: negatives/fractions are clamped to the int ≥ 0 below them. */
export function variantIndex(variant: number): number {
  return Math.max(0, Math.floor(variant));
}

/**
 * Generated caption number `variant` (prd 3.22.8.5): element `variant mod n` of
 * {@link captionCycle}; no candidate → {@link fallbackCaption}. Ignores the other carousels of the
 * plan — the displayed caption of a plan comes from `captionsForPlan` (prd 3.22.8.7.2).
 *
 * @param variant int ≥ 0 (`CarouselOverride.caption.variant`); negatives/fractions are clamped
 */
export function pickCaption(
  ctx: CaptionContext,
  bank: CaptionBank,
  variant: number,
): GeneratedCaption {
  const cycle = captionCycle(ctx, bank);
  return (
    cycle[variantIndex(variant) % Math.max(1, cycle.length)] ?? {
      text: fallbackCaption(ctx),
      templateId: null,
    }
  );
}

/** Text of {@link pickCaption} (prd 3.22.8.5). */
export function generateCaption(ctx: CaptionContext, bank: CaptionBank, variant: number): string {
  return pickCaption(ctx, bank, variant).text;
}

/**
 * Displayed caption of a carousel (prd 3.22.8.1): the user's `text` if present, else the generated
 * caption of `variant ?? 0`.
 */
export function captionFor(
  ctx: CaptionContext,
  bank: CaptionBank,
  override: CaptionOverride | undefined,
): string {
  return override?.text ?? generateCaption(ctx, bank, override?.variant ?? 0);
}
