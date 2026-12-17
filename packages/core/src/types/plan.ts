import { z } from 'zod';

import {
  CAPTION_TEXT_MAX,
  CAROUSEL_SIZE_MAX,
  COVER_OPTIONS_MAX,
  ENHANCE_BLACK_MAX,
  ENHANCE_CONTRAST_MAX,
  ENHANCE_GAMMA_MAX,
  ENHANCE_GAMMA_MIN,
  ENHANCE_HIGHLIGHTS_MAX,
  ENHANCE_SHADOWS_MAX,
  ENHANCE_STRENGTH_STEP,
  ENHANCE_VIBRANCE_MAX,
  ENHANCE_WHITE_MIN,
  SUMMARY_ALTERNATES_MAX,
  WB_GAIN_MAX,
  WB_GAIN_MIN,
} from '../constants';
import { type Rect, rectSchema } from './geometry';
import { type ParseResult, parseWith, safeParseWith } from './parse';
import type { DeepReadonly } from './readonly';
import { carouselSizeSchema, lookSchema, seedSchema, slideFormatSchema } from './request';

/** Overrides key of the trip summary carousel; therefore no chapter may use this id (prd 2.3). */
export const SUMMARY_KEY = 'summary';

/** Reasons that require `duplicateOf` (prd 2.3, prd 3.1.4, prd 3.4.4). */
export const DUPLICATE_REASONS = ['exact_duplicate', 'near_duplicate'] as const;

/** Reasons that must not carry `duplicateOf` (prd 2.3). */
export const NON_DUPLICATE_REASONS = [
  'screenshot',
  'document',
  'blurry',
  'dark',
  'accidental',
  'out_of_range',
  'unsupported',
  'decode_failed',
] as const;

/** Why an item is not used (prd 2.3). */
export const EXCLUDE_REASONS = [...DUPLICATE_REASONS, ...NON_DUPLICATE_REASONS] as const;

/** Exclusion reason (prd 2.3). */
export type ExcludeReason = (typeof EXCLUDE_REASONS)[number];

const itemIdSchema = z.string().min(1);
/** Epoch ms (UTC instant). */
const epochMsSchema = z.number().int();
const wbGainSchema = z.number().min(WB_GAIN_MIN).max(WB_GAIN_MAX);

/** Slide framing mode (prd 2.3, prd 3.8). */
export const SLIDE_MODES = ['crop', 'fit'] as const;

/** Slide framing mode. */
export type SlideMode = (typeof SLIDE_MODES)[number];

function isFullFrame(r: Rect): boolean {
  return r.x === 0 && r.y === 0 && r.w === 1 && r.h === 1;
}

/**
 * Per-slide color, v2 (prd 3.20.2; replaces prd 3.8.6 `exposureGain`). All values are on
 * sRGB-encoded 0..1 values; every parameter is bounded by its prd 3.20.3 clamp:
 * - `wbGain` `[r, g, b]` white-balance gains (applied in linear light by the renderer);
 * - `black` / `white` levels (`(x − black) / (white − black)`);
 * - `gamma` (`x^gamma`, < 1 brightens);
 * - `shadows` / `highlights` local tone strengths;
 * - `contrast` mix toward an S-curve centered at `pivot` (0..1 luma);
 * - `vibrance` chroma boost of muted colors.
 * Identity (`IDENTITY_COLOR`): `wbGain [1,1,1], black 0, white 1, gamma 1, shadows 0,
 * highlights 0, contrast 0, pivot 0.5, vibrance 0`.
 */
export const slideColorSchema = z.object({
  wbGain: z.tuple([wbGainSchema, wbGainSchema, wbGainSchema]),
  black: z.number().min(0).max(ENHANCE_BLACK_MAX),
  white: z.number().min(ENHANCE_WHITE_MIN).max(1),
  gamma: z.number().min(ENHANCE_GAMMA_MIN).max(ENHANCE_GAMMA_MAX),
  shadows: z.number().min(0).max(ENHANCE_SHADOWS_MAX),
  highlights: z.number().min(0).max(ENHANCE_HIGHLIGHTS_MAX),
  contrast: z.number().min(0).max(ENHANCE_CONTRAST_MAX),
  pivot: z.number().min(0).max(1),
  vibrance: z.number().min(0).max(ENHANCE_VIBRANCE_MAX),
});

/**
 * One carousel slide (prd 2.3): `crop` is a normalized source rect; a `fit` slide uses the full
 * frame (prd 3.8.5).
 */
export const slideSchema = z
  .object({
    itemId: itemIdSchema,
    mode: z.enum(SLIDE_MODES),
    crop: rectSchema,
    color: slideColorSchema,
  })
  .refine((s) => s.mode !== 'fit' || isFullFrame(s.crop), {
    message: 'fit slide crop must be the full frame',
    path: ['crop'],
  });

/**
 * Carousel (prd 2.3): `slides[0]` is the cover, so `coverId === slides[0].itemId`; ids unique;
 * at most {@link CAROUSEL_SIZE_MAX} slides (generated carousels stay ≤ `carouselSize`, user
 * `added` slides may grow it up to the maximum, prd 3.19.2).
 * `coverOptions` (prd 3.16.7) = the first ≤ {@link COVER_OPTIONS_MAX} slide ids of the automatic
 * order, unique, default `[]` (older persisted shapes parse). They are not required to be current
 * slides: user overrides may remove slides, and the UI filters the options.
 */
export const carouselSchema = z
  .object({
    coverId: itemIdSchema,
    slides: z.array(slideSchema).min(1).max(CAROUSEL_SIZE_MAX), // prd 3.19.2
    coverOptions: z.array(itemIdSchema).max(COVER_OPTIONS_MAX).default([]),
  })
  .superRefine((c, ctx) => {
    if (c.slides[0]?.itemId !== c.coverId) {
      ctx.addIssue({
        code: 'custom',
        message: 'coverId must equal slides[0].itemId',
        path: ['coverId'],
      });
    }
    addDuplicateIssues(
      c.slides.map((s) => s.itemId),
      ctx,
      ['slides'],
      'carousel slide itemIds must be unique',
    );
    addDuplicateIssues(
      c.coverOptions,
      ctx,
      ['coverOptions'],
      'carousel coverOptions must be unique', // prd 3.16.7
    );
  });

/**
 * Chapter place from offline reverse geocoding (prd 2.3, prd 3.6.4, prd 3.10): a city `name` and its
 * `country`; country-only lookups (no city within 50 km) give `{ name: null, country }`. At least
 * one of the two is set; no place at all is `Chapter.place = null`.
 */
export const placeSchema = z
  .object({
    name: z.string().min(1).nullable(),
    country: z.string().min(1).nullable(),
  })
  .refine((p) => p.name !== null || p.country !== null, {
    message: 'place needs a name or a country',
    path: ['name'],
  });

/**
 * Chapter (prd 2.3, prd 3.6). `itemIds` = kept photos, `videoIds` = kept videos — disjoint, both
 * chronological, together non-empty; `dateFrom`/`dateTo` are epoch ms. Carousel slides are kept
 * photos (videos are never slides): generated slides come from `itemIds`, user-added slides
 * (prd 3.19.2) may be kept photos of another chapter — checked at plan level;
 * `alternates` (prd 3.7.5) never repeat a carousel slide.
 */
export const chapterSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .refine((id) => id !== SUMMARY_KEY, {
        message: `chapter id "${SUMMARY_KEY}" is reserved for the summary`,
      }),
    title: z.string().min(1),
    place: placeSchema.nullable(),
    dateFrom: epochMsSchema,
    dateTo: epochMsSchema,
    itemIds: z.array(itemIdSchema),
    videoIds: z.array(itemIdSchema),
    carousel: carouselSchema.nullable(),
    alternates: z.array(itemIdSchema),
    /**
     * Part of the day of an episode of a split dense chapter (prd 3.18.1.4, prd 3.22.6.7), e.g.
     * `"утро"` or `"день, часть 1"`; absent for unsplit chapters. Plan `version` stays 1.
     */
    part: z.string().min(1).optional(),
  })
  .superRefine((ch, ctx) => {
    if (ch.dateFrom > ch.dateTo) {
      ctx.addIssue({
        code: 'custom',
        message: 'chapter dateFrom must be <= dateTo',
        path: ['dateTo'],
      });
    }
    addDuplicateIssues(ch.itemIds, ctx, ['itemIds'], 'chapter itemIds must be unique');
    addDuplicateIssues(ch.videoIds, ctx, ['videoIds'], 'chapter videoIds must be unique');
    addDuplicateIssues(ch.alternates, ctx, ['alternates'], 'chapter alternates must be unique');
    if (ch.itemIds.length + ch.videoIds.length === 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'chapter must contain a kept item',
        path: ['itemIds'],
      });
    }
    const photoIds = new Set(ch.itemIds);
    ch.videoIds.forEach((id, i) => {
      if (photoIds.has(id)) {
        ctx.addIssue({
          code: 'custom',
          message: 'chapter videoIds must not repeat itemIds',
          path: ['videoIds', i],
        });
      }
    });
    if (ch.carousel !== null) addAlternateIssues(ch.alternates, ch.carousel, ctx);
  });

/**
 * Trip summary "best of" (prd 3.7b). Slides come from the kept photos of any chapter;
 * `alternates` (prd 3.7b.9) are at most {@link SUMMARY_ALTERNATES_MAX} kept photos not in it.
 */
export const summarySchema = z
  .object({
    title: z.string().min(1),
    carousel: carouselSchema,
    alternates: z.array(itemIdSchema).max(SUMMARY_ALTERNATES_MAX),
  })
  .superRefine((s, ctx) => {
    addDuplicateIssues(s.alternates, ctx, ['alternates'], 'summary alternates must be unique');
    addAlternateIssues(s.alternates, s.carousel, ctx);
  });

/**
 * Excluded item (prd 2.3): `duplicateOf` is required for duplicate reasons and forbidden otherwise.
 */
export const excludedItemSchema = z.discriminatedUnion('reason', [
  z
    .object({
      itemId: itemIdSchema,
      reason: z.enum(DUPLICATE_REASONS),
      duplicateOf: itemIdSchema,
    })
    .refine((e) => e.duplicateOf !== e.itemId, {
      message: 'an item cannot be a duplicate of itself',
      path: ['duplicateOf'],
    }),
  z.strictObject({
    itemId: itemIdSchema,
    reason: z.enum(NON_DUPLICATE_REASONS),
  }),
]);

/** Suspect reasons (prd 3.3.6): kept photos that look like junk but are not excluded. */
export const SUSPECT_REASONS = ['document'] as const;

/**
 * Suspect photo (prd 2.3, prd 3.3.6): stays kept in its chapter, is never a carousel slide, and
 * the user confirms (→ `excluded` with the same reason) or clears it (prd 3.11.6).
 */
export const suspectItemSchema = z.strictObject({
  itemId: itemIdSchema,
  reason: z.enum(SUSPECT_REASONS),
});

const tripPlanObjectSchema = z.object({
  version: z.literal(1),
  seed: seedSchema,
  look: lookSchema,
  carouselSize: carouselSizeSchema,
  /** Slide format the slides were framed for (prd 3.22.3); `version` stays 1. */
  format: slideFormatSchema,
  chapters: z.array(chapterSchema),
  summary: summarySchema.nullable(),
  trips: z
    .array(
      z.object({
        key: z.string().min(1),
        name: z.string().min(1),
        chapterIds: z.array(z.string()).min(1),
        summary: summarySchema.nullable(),
      }),
    )
    .optional(),
  excluded: z.array(excludedItemSchema),
  undated: z.array(itemIdSchema),
  suspects: z.array(suspectItemSchema),
});

/**
 * TripPlan — the central contract core → UI → export (prd 2.3). Cross-field invariants:
 * chapter ids unique and not `"summary"`; chapters chronological; an item belongs to one chapter;
 * chapter and summary slides are kept photos of some chapter (a chapter slide of another chapter
 * is a user-added slide, prd 3.19.2); summary alternates are kept photos; a summary exists only
 * with ≥ 2 chapter carousels (prd 3.7b.1); an item is never both kept and excluded; excluded and
 * undated ids are unique; suspects are unique kept photos and never a slide (prd 3.3.6).
 */
export const tripPlanSchema = tripPlanObjectSchema.superRefine((plan, ctx) => {
  checkChapters(plan.chapters, ctx);
  checkChapterSlides(plan, ctx);
  checkSummary(plan, ctx);
  if (plan.trips) {
    const byId = new Map(plan.chapters.map((c) => [c.id, c]));
    const assigned = new Set<string>();
    const keys = new Set([SUMMARY_KEY, ...byId.keys()]);
    const suspects = new Set(plan.suspects.map((s) => s.itemId));
    for (const [i, trip] of plan.trips.entries()) {
      const invalid = () =>
        ctx.addIssue({
          code: 'custom',
          path: ['trips', i],
          message: 'Invalid trip membership or summary',
        });
      if (keys.has(trip.key)) invalid();
      keys.add(trip.key);
      const own = new Set<string>();
      for (const id of trip.chapterIds) {
        const chapter = byId.get(id);
        if (!chapter || assigned.has(id)) invalid();
        assigned.add(id);
        for (const item of chapter?.itemIds ?? []) own.add(item);
      }
      if (
        trip.summary &&
        (trip.summary.carousel.slides.some((s) => !own.has(s.itemId) || suspects.has(s.itemId)) ||
          trip.summary.alternates.some((id) => !own.has(id)))
      )
        invalid();
    }
    if (assigned.size !== byId.size)
      ctx.addIssue({ code: 'custom', path: ['trips'], message: 'Missing chapter' });
  }
  checkExcluded(plan, ctx);
  checkSuspects(plan, ctx);
  addDuplicateIssues(plan.undated, ctx, ['undated'], 'undated itemIds must be unique');
});

/** Slide color v2 (prd 3.20.2). */
export type SlideColor = DeepReadonly<z.output<typeof slideColorSchema>>;
/** One carousel slide (prd 2.3). */
export type Slide = DeepReadonly<z.output<typeof slideSchema>>;
/** Carousel; `slides[0]` is the cover (prd 2.3). */
export type Carousel = DeepReadonly<z.output<typeof carouselSchema>>;
/** Chapter place (prd 3.6.4). */
export type Place = DeepReadonly<z.output<typeof placeSchema>>;
/** Trip chapter (prd 2.3). */
export type Chapter = DeepReadonly<z.output<typeof chapterSchema>>;
/** Trip summary carousel (prd 3.7b). */
export type TripSummary = DeepReadonly<z.output<typeof summarySchema>>;
/** Suspect photo (prd 3.3.6). */
export type SuspectItem = DeepReadonly<z.output<typeof suspectItemSchema>>;
/** Excluded item with reason (prd 2.3). */
export type ExcludedItem = DeepReadonly<z.output<typeof excludedItemSchema>>;
/** The trip plan (prd 2.3). */
export type TripPlan = DeepReadonly<z.output<typeof tripPlanSchema>>;

/**
 * Caption edits of one carousel (prd 3.22.8.1). The text limit counts Unicode code points (like
 * the caption style rules), not UTF-16 units: an emoji is one character.
 */
export const captionOverrideSchema = z.object({
  text: z
    .string()
    .min(1)
    .refine((text) => [...text].length <= CAPTION_TEXT_MAX, {
      message: `caption text longer than ${String(CAPTION_TEXT_MAX)} characters`,
    })
    .optional(),
  variant: z.number().int().min(0).optional(),
});

/**
 * User edits of one carousel (a chapter or the summary), applied on top of a generated plan
 * (prd 2.3, prd 3.11.2). All fields optional; ids that no longer exist after regeneration are
 * ignored on apply (Task 18):
 * - `replaced`: old slide itemId → new itemId (from alternates);
 * - `removed`: slide itemIds dropped from the carousel;
 * - `added`: kept photos of the trip appended as slides (prd 3.19.1), unique, neither `removed`
 *   nor a `replaced` target;
 * - `slideOrder`: desired order of the resulting slide itemIds (after replace/remove/add);
 * - `coverId`: the chosen cover (moved to slide 0);
 * - `modes`: itemId → forced `crop`/`fit`;
 * - `title`: renamed chapter / summary title;
 * - `excludedFromExport`: the whole carousel is skipped by export;
 * - `caption` (prd 3.22.8.1): `text` — the user-edited caption (1..{@link CAPTION_TEXT_MAX} code points),
 *   shown instead of the generated one; `variant` — index of the generated variant (int ≥ 0,
 *   default 0). Plan overrides `version` stays 1.
 *
 * The schema validates shape and the `added` overlaps (prd 3.19.1) only. Precedence between
 * fields (e.g. a `coverId` that was also `removed`) and dropping of inconsistent or stale entries
 * are decided by the applier (Task 18, prd 3.19.2).
 */
export const carouselOverrideSchema = z
  .object({
    slideOrder: z.array(itemIdSchema).optional(),
    removed: z.array(itemIdSchema).optional(),
    added: z.array(itemIdSchema).optional(), // prd 3.19.1
    replaced: z.record(itemIdSchema, itemIdSchema).optional(),
    coverId: itemIdSchema.optional(),
    modes: z.record(itemIdSchema, z.enum(SLIDE_MODES)).optional(),
    title: z.string().min(1).optional(),
    excludedFromExport: z.boolean().optional(),
    caption: captionOverrideSchema.optional(), // prd 3.22.8.1
  })
  .superRefine((o, ctx) => {
    addDuplicateIssues(o.slideOrder ?? [], ctx, ['slideOrder'], 'slideOrder ids must be unique');
    addDuplicateIssues(o.removed ?? [], ctx, ['removed'], 'removed ids must be unique');
    for (const [from, to] of Object.entries(o.replaced ?? {})) {
      if (from === to) {
        ctx.addIssue({
          code: 'custom',
          message: 'an item cannot replace itself',
          path: ['replaced', from],
        });
      }
    }
    addAddedIssues(o.added ?? [], o.removed ?? [], Object.values(o.replaced ?? {}), ctx);
  });

/** Float tolerance of the {@link ENHANCE_STRENGTH_STEP} check (UI sliders produce e.g. 0.30000000000000004). */
const STRENGTH_STEP_EPSILON = 1e-6;

function isStrengthStep(s: number): boolean {
  const steps = s / ENHANCE_STRENGTH_STEP;
  return Math.abs(steps - Math.round(steps)) <= STRENGTH_STEP_EPSILON;
}

/**
 * Auto-enhance switches (prd 3.20.5), all optional: `enabled` — the trip switch (default on);
 * `strength` — 0..1 in steps of 0.1 (default 1), within a float tolerance; `carousels` — per
 * carousel key (chapter id or `"summary"`); `items` — per photo id. The effective switch of a
 * slide is `items[id] ?? carousels[key] ?? enabled ?? true`.
 */
export const enhanceOverrideSchema = z.object({
  enabled: z.boolean().optional(),
  strength: z
    .number()
    .min(0)
    .max(1)
    .refine(isStrengthStep, { message: 'strength must be a multiple of 0.1' })
    .optional(),
  carousels: z.record(z.string().min(1), z.boolean()).optional(),
  items: z.record(itemIdSchema, z.boolean()).optional(),
});

/**
 * User overrides of a plan (prd 2.3), persisted per trip (prd 3.9.2).
 * `carousels` is keyed by chapter id or {@link SUMMARY_KEY}; `restored` lists excluded items the
 * user brought back (prd 3.11.3); `clearedSuspects` are suspects the user kept as regular photos,
 * `confirmedSuspects` are suspects the user excluded (prd 3.11.6) — the two lists are disjoint;
 * `enhance` (optional, prd 3.20.5) switches and scales the auto-enhance; `carouselOrder`
 * (optional, prd 3.22.6.6) is the user's publication order of carousel keys — unique, applied
 * only within a day group by `publicationOrder`; `tripName` (optional, prd 3.22.7.4) is the trip
 * name the user typed in the save-all dialog (absent = the default name); `version` stays 1.
 */
export const planOverridesSchema = z
  .object({
    version: z.literal(1),
    carousels: z.record(z.string().min(1), carouselOverrideSchema),
    restored: z.array(itemIdSchema),
    clearedSuspects: z.array(itemIdSchema),
    confirmedSuspects: z.array(itemIdSchema),
    enhance: enhanceOverrideSchema.optional(), // prd 3.20.5
    carouselOrder: z.array(z.string().min(1)).optional(), // prd 3.22.6.6
    tripName: z.string().trim().min(1).optional(), // prd 3.22.7.4
  })
  .superRefine((o, ctx) => {
    addDuplicateIssues(o.restored, ctx, ['restored'], 'restored ids must be unique');
    addDuplicateIssues(
      o.carouselOrder ?? [],
      ctx,
      ['carouselOrder'],
      'carouselOrder keys must be unique', // prd 3.22.6.6
    );
    addDuplicateIssues(
      o.clearedSuspects,
      ctx,
      ['clearedSuspects'],
      'clearedSuspects ids must be unique',
    );
    addDuplicateIssues(
      o.confirmedSuspects,
      ctx,
      ['confirmedSuspects'],
      'confirmedSuspects ids must be unique',
    );
    const cleared = new Set(o.clearedSuspects);
    o.confirmedSuspects.forEach((id, i) => {
      if (cleared.has(id)) {
        ctx.addIssue({
          code: 'custom',
          message: 'a suspect cannot be both cleared and confirmed',
          path: ['confirmedSuspects', i],
        });
      }
    });
  });

/** Edits of one carousel (prd 2.3). */
export type CarouselOverride = DeepReadonly<z.output<typeof carouselOverrideSchema>>;
/** Caption edits of one carousel (prd 3.22.8.1). */
export type CaptionOverride = DeepReadonly<z.output<typeof captionOverrideSchema>>;
/** Auto-enhance overrides (prd 3.20.5). */
export type EnhanceOverride = DeepReadonly<z.output<typeof enhanceOverrideSchema>>;
/** User overrides of a plan (prd 2.3). */
export type PlanOverrides = DeepReadonly<z.output<typeof planOverridesSchema>>;

/** Empty overrides (no user edits). */
export const EMPTY_PLAN_OVERRIDES: PlanOverrides = Object.freeze({
  version: 1,
  carousels: Object.freeze({}),
  restored: Object.freeze([]),
  clearedSuspects: Object.freeze([]),
  confirmedSuspects: Object.freeze([]),
});

/**
 * Validates a TripPlan (prd 2.3).
 *
 * @throws AppError `E_INTERNAL` (prd §4 "invalid plan") with the `ZodError` as `cause`
 */
export function parseTripPlan(value: unknown): TripPlan {
  return parseWith(tripPlanSchema, value, 'TripPlan');
}

/** Non-throwing {@link parseTripPlan}: returns the plan or an `E_INTERNAL` AppError. */
export function safeParseTripPlan(value: unknown): ParseResult<TripPlan> {
  return safeParseWith(tripPlanSchema, value, 'TripPlan');
}

/**
 * Validates plan overrides (prd 2.3), e.g. restored from IndexedDB.
 *
 * @throws AppError `E_INTERNAL` with the `ZodError` as `cause`
 */
export function parsePlanOverrides(value: unknown): PlanOverrides {
  return parseWith(planOverridesSchema, value, 'PlanOverrides');
}

/** Non-throwing {@link parsePlanOverrides}. */
export function safeParsePlanOverrides(value: unknown): ParseResult<PlanOverrides> {
  return safeParseWith(planOverridesSchema, value, 'PlanOverrides');
}

// --- invariant helpers -------------------------------------------------------------------------

type Ctx = z.RefinementCtx;
type Path = ReadonlyArray<string | number>;
type RawPlan = z.output<typeof tripPlanObjectSchema>;

function addDuplicateIssues(
  ids: ReadonlyArray<string>,
  ctx: Ctx,
  path: Path,
  message: string,
): void {
  const seen = new Set<string>();
  ids.forEach((id, i) => {
    if (seen.has(id)) ctx.addIssue({ code: 'custom', message, path: [...path, i] });
    seen.add(id);
  });
}

/** prd 3.19.1: `added` ids are unique and neither `removed` nor a `replaced` target. */
function addAddedIssues(
  added: ReadonlyArray<string>,
  removed: ReadonlyArray<string>,
  replacedTargets: ReadonlyArray<string>,
  ctx: Ctx,
): void {
  addDuplicateIssues(added, ctx, ['added'], 'added ids must be unique');
  const removedIds = new Set(removed);
  const targets = new Set(replacedTargets);
  added.forEach((id, i) => {
    if (removedIds.has(id)) {
      ctx.addIssue({ code: 'custom', message: 'added id must not be removed', path: ['added', i] });
    }
    if (targets.has(id)) {
      ctx.addIssue({
        code: 'custom',
        message: 'added id must not be a replaced target',
        path: ['added', i],
      });
    }
  });
}

function addSubsetIssues(
  ids: ReadonlyArray<string>,
  allowed: ReadonlySet<string>,
  ctx: Ctx,
  path: Path,
  message: string,
): void {
  ids.forEach((id, i) => {
    if (!allowed.has(id)) ctx.addIssue({ code: 'custom', message, path: [...path, i] });
  });
}

function addAlternateIssues(
  alternates: ReadonlyArray<string>,
  carousel: z.output<typeof carouselSchema>,
  ctx: Ctx,
): void {
  const slideIds = new Set(carousel.slides.map((s) => s.itemId));
  alternates.forEach((id, i) => {
    if (slideIds.has(id)) {
      ctx.addIssue({
        code: 'custom',
        message: 'alternates must not repeat a slide',
        path: ['alternates', i],
      });
    }
  });
}

function keptIds(chapter: z.output<typeof chapterSchema>): string[] {
  return [...chapter.itemIds, ...chapter.videoIds];
}

function checkChapters(chapters: RawPlan['chapters'], ctx: Ctx): void {
  addDuplicateIssues(
    chapters.map((c) => c.id),
    ctx,
    ['chapters'],
    'chapter ids must be unique',
  );
  const owner = new Map<string, number>();
  chapters.forEach((chapter, i) => {
    const prev = chapters[i - 1];
    if (prev !== undefined && chapter.dateFrom < prev.dateFrom) {
      ctx.addIssue({
        code: 'custom',
        message: 'chapters must be chronological',
        path: ['chapters', i, 'dateFrom'],
      });
    }
    for (const id of new Set(keptIds(chapter))) {
      if (owner.has(id) && owner.get(id) !== i) {
        ctx.addIssue({
          code: 'custom',
          message: 'an item must belong to one chapter',
          path: ['chapters', i],
        });
      }
      owner.set(id, i);
    }
  });
}

/** Chapter slides are kept photos of some chapter (own or, when user-added, another; prd 3.19.2). */
function checkChapterSlides(plan: RawPlan, ctx: Ctx): void {
  const keptPhotos = new Set(plan.chapters.flatMap((c) => c.itemIds));
  plan.chapters.forEach((chapter, i) => {
    if (chapter.carousel === null) return;
    addSubsetIssues(
      chapter.carousel.slides.map((s) => s.itemId),
      keptPhotos,
      ctx,
      ['chapters', i, 'carousel', 'slides'],
      'carousel slide must be a kept photo of some chapter',
    );
  });
}

function checkSummary(plan: RawPlan, ctx: Ctx): void {
  if (plan.summary === null) return;
  const withCarousel = plan.chapters.filter((c) => c.carousel !== null).length;
  if (withCarousel < 2) {
    ctx.addIssue({
      code: 'custom',
      message: 'summary requires at least 2 chapters with carousels', // prd 3.7b.1
      path: ['summary'],
    });
  }
  const keptPhotos = new Set(plan.chapters.flatMap((c) => c.itemIds));
  addSubsetIssues(
    plan.summary.carousel.slides.map((s) => s.itemId),
    keptPhotos,
    ctx,
    ['summary', 'carousel', 'slides'],
    'summary slide must be a kept photo of some chapter',
  );
  addSubsetIssues(
    plan.summary.alternates,
    keptPhotos,
    ctx,
    ['summary', 'alternates'],
    'summary alternate must be a kept photo of some chapter', // prd 3.7b.9
  );
}

function checkExcluded(plan: RawPlan, ctx: Ctx): void {
  addDuplicateIssues(
    plan.excluded.map((e) => e.itemId),
    ctx,
    ['excluded'],
    'excluded itemIds must be unique',
  );
  const kept = new Set(plan.chapters.flatMap(keptIds));
  plan.excluded.forEach((e, i) => {
    if (kept.has(e.itemId)) {
      ctx.addIssue({
        code: 'custom',
        message: 'an item cannot be both kept and excluded',
        path: ['excluded', i, 'itemId'],
      });
    }
  });
}

function checkSuspects(plan: RawPlan, ctx: Ctx): void {
  const ids = plan.suspects.map((s) => s.itemId);
  addDuplicateIssues(ids, ctx, ['suspects'], 'suspect itemIds must be unique');
  addSubsetIssues(
    ids,
    new Set(plan.chapters.flatMap((c) => c.itemIds)),
    ctx,
    ['suspects'],
    'suspect must be a kept photo of some chapter', // prd 3.3.6
  );
  const slides = new Set(
    [...plan.chapters.map((c) => c.carousel), plan.summary?.carousel ?? null].flatMap((c) =>
      c === null ? [] : c.slides.map((s) => s.itemId),
    ),
  );
  ids.forEach((id, i) => {
    if (slides.has(id)) {
      ctx.addIssue({
        code: 'custom',
        message: 'a suspect must not be a carousel slide', // prd 3.7.0, prd 3.7b.3
        path: ['suspects', i],
      });
    }
  });
}
