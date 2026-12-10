/**
 * Caption phrase bank (prd 3.22.8.3): hand-written Russian templates in `captions/ru.json`, own work
 * (CC0-1.0). Data + schema only: core picks and fills the templates (the app injects the parsed bank).
 */
import { z } from 'zod';

/** Carousel scenes (prd 3.22.8.4), same ids and order as `ml/scenes.json` `sceneLabels`. */
export const CAPTION_SCENES = [
  'sea',
  'mountains',
  'oldtown',
  'street',
  'nature',
  'food',
  'night',
  'snow',
] as const;
export type CaptionScene = (typeof CAPTION_SCENES)[number];

/** Day parts a template can be tagged with (prd 3.22.8.3); the `{dayPart}` slot values are Russian. */
export const CAPTION_DAY_PARTS = ['morning', 'day', 'evening', 'night'] as const;
export type CaptionDayPart = (typeof CAPTION_DAY_PARTS)[number];

/**
 * Template slots (prd 3.22.8.3), written as `{name}` in the template text. No clock time: `{time}`
 * was removed by the owner gate (prd 3.22.8.7.1), so a template using it fails as an unknown slot.
 */
export const CAPTION_SLOTS = ['place', 'dayPart', 'date', 'days'] as const;
export type CaptionSlot = (typeof CAPTION_SLOTS)[number];

export const CAPTION_KINDS = ['chapter', 'summary'] as const;
export type CaptionKind = (typeof CAPTION_KINDS)[number];

const SLOT_PATTERN = /\{([^{}]*)\}/g;

/** Slot names used in a template text, in order of first appearance (unknown names included). */
export function captionTemplateSlots(text: string): ReadonlyArray<string> {
  return [...new Set([...text.matchAll(SLOT_PATTERN)].map((m) => m[1] ?? ''))];
}

const templateSchema = z
  .object({
    id: z.string().min(1),
    text: z.string().min(1),
    kind: z.enum(CAPTION_KINDS),
    scene: z.enum([...CAPTION_SCENES, 'any']),
    dayPart: z.enum([...CAPTION_DAY_PARTS, 'any']),
    /** Exactly the set of slots used in `text`. */
    needs: z.array(z.enum(CAPTION_SLOTS)),
    /** true → only for carousels with a people slide (faces ≥ 1 on ≥ 2 slides, prd 3.22.8.2). */
    people: z.boolean(),
    /**
     * Summary only: the template fits only a trip of at least this many days (e.g. «каждый день был
     * не похож на предыдущий»); core skips it for shorter trips. Absent → any length.
     */
    minDays: z.number().int().min(2).optional(),
  })
  .readonly()
  .superRefine((t, ctx) => {
    const used = captionTemplateSlots(t.text);
    const unknown = used.filter((s) => !(CAPTION_SLOTS as ReadonlyArray<string>).includes(s));
    if (unknown.length > 0)
      ctx.addIssue({ code: 'custom', message: `${t.id}: unknown slots ${unknown.join(', ')}` });
    if (t.minDays !== undefined && t.kind !== 'summary') {
      ctx.addIssue({ code: 'custom', message: `${t.id}: minDays is for summary templates only` });
    }
    const needs = new Set<string>(t.needs);
    if (
      needs.size !== t.needs.length ||
      needs.size !== used.length ||
      used.some((s) => !needs.has(s))
    ) {
      ctx.addIssue({ code: 'custom', message: `${t.id}: needs must equal the slots of the text` });
    }
  });

/** Schema of `captions/<lang>.json`. */
export const captionBankSchema = z
  .object({
    $comment: z.string().optional(),
    version: z.literal(1),
    templates: z.array(templateSchema).min(1).readonly(),
  })
  .readonly()
  .superRefine((bank, ctx) => {
    const seen = new Set<string>();
    for (const t of bank.templates) {
      if (seen.has(t.id))
        ctx.addIssue({ code: 'custom', message: `duplicate template id ${t.id}` });
      seen.add(t.id);
    }
  });

export type CaptionTemplate = z.infer<typeof templateSchema>;
export type CaptionBank = z.infer<typeof captionBankSchema>;

/**
 * Validates a phrase bank (the committed JSON is checked by the assets test, so a failure here is a
 * build defect, not an expected runtime case). Throws `ZodError` when the JSON is malformed.
 */
export function parseCaptionBank(json: unknown): CaptionBank {
  return captionBankSchema.parse(json);
}

let ruBank: Promise<CaptionBank> | undefined;

/** Lazily loads (separate chunk) and validates the Russian phrase bank; memoized. */
export function loadCaptionBankRu(): Promise<CaptionBank> {
  ruBank ??= import('../captions/ru.json').then((m) => parseCaptionBank(m.default));
  return ruBank;
}
