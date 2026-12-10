// Test-only Node access: reads the shipped phrase bank.
// eslint-disable-next-line no-restricted-imports -- the real phrase bank lives in packages/assets
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  type CaptionBank,
  type CaptionItem,
  captionContext,
  captionCycle,
  captionsForPlan,
  type CaptionTemplate,
  pickCaption,
  planCaptionText,
  planCaptionVariant,
  type PlanCaptionsInput,
  type PlanOverrides,
  SUMMARY_KEY,
  type TripPlan,
} from '../src/index';
import { makeChapter, makeFeatures, makeOverrides, makePlan, makeSummary } from './factories';

// ---------- helpers ----------

const HOUR_MS = 3_600_000;
/** 2025-05-14 10:00 UTC; items carry offset 0, so wall time = UTC. */
const DAY_START = Date.UTC(2025, 4, 14, 10);

function tpl(id: string, kind: CaptionTemplate['kind'] = 'chapter'): CaptionTemplate {
  return {
    id,
    text: `${id}: тихий день в дороге и много новых кадров 🌿`,
    kind,
    scene: 'any',
    dayPart: 'any',
    needs: [],
    people: false,
  };
}

function bankOf(chapterIds: ReadonlyArray<string>, summaryIds: ReadonlyArray<string> = []) {
  return {
    templates: [...chapterIds.map((id) => tpl(id)), ...summaryIds.map((id) => tpl(id, 'summary'))],
  } satisfies CaptionBank;
}

/** `n` chapters with carousels, two hours apart on one day (one review group). */
function planOf(n: number, withSummary = false): TripPlan {
  const chapters = Array.from({ length: n }, (_, i) =>
    makeChapter(i + 1, { dateFrom: DAY_START + i * 2 * HOUR_MS }),
  );
  return makePlan({ chapters, summary: withSummary ? makeSummary(chapters) : null });
}

function itemsOf(plan: TripPlan): Map<string, CaptionItem> {
  return new Map(
    plan.chapters.flatMap((c) =>
      c.itemIds.map((id, i): [string, CaptionItem] => [
        id,
        { capturedAt: c.dateFrom + i * 60_000, tzOffsetMin: 0, features: makeFeatures() },
      ]),
    ),
  );
}

function input(
  plan: TripPlan,
  bank: CaptionBank,
  overrides: PlanOverrides = makeOverrides(),
): PlanCaptionsInput {
  return { plan, overrides, items: itemsOf(plan), fallbackOffsetMin: 0, sceneModel: null, bank };
}

function defaults(i: PlanCaptionsInput): Array<string | null> {
  return captionsForPlan(i).entries.map((e) => e.generated.templateId);
}

// ---------- prd 3.22.8.7.2 ----------

describe('captionsForPlan', () => {
  it('gives every carousel a different default while unused candidates remain', () => {
    // prd 3.22.8.7.2: no template is the default of two carousels while candidates remain
    // Seed 43: the plain variant 0 of chapter-1 and chapter-2 is the same template.
    const i = input({ ...planOf(3), seed: 43 }, bankOf(['a', 'b', 'c']));
    const plainV0 = ['chapter-1', 'chapter-2'].map((key) => {
      const ctx = captionContext({ ...i, key });
      return ctx === null ? null : pickCaption(ctx, i.bank, 0).templateId;
    });

    const ids = defaults(i);

    expect(plainV0[0]).toBe(plainV0[1]);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
  });

  it('takes the first unused candidate of the cycle as the default', () => {
    // prd 3.22.8.7.2: skip used templates, next candidate in the cycle of prd 3.22.8.5
    const plan = planOf(4);
    const bank = bankOf(['a', 'b', 'c', 'd']);

    const { entries } = captionsForPlan(input(plan, bank));

    const used = new Set<string>();
    for (const e of entries) {
      const expected = e.cycle.findIndex((c) => !used.has(c.templateId ?? ''));
      expect(e.defaultIndex, e.key).toBe(expected);
      used.add(e.generated.templateId ?? '');
    }
  });

  it('keeps the plain variant 0 for the first carousel', () => {
    // prd 3.22.8.7.2: nothing is used yet, so the first carousel shows its own variant 0
    const i = input(planOf(3), bankOf(['a', 'b', 'c']));
    const ctx = captionContext({ ...i, key: 'chapter-1' });

    const first = captionsForPlan(i).entries[0];

    expect(first?.key).toBe('chapter-1');
    expect(first?.defaultIndex).toBe(0);
    expect(ctx === null ? null : first?.text).toBe(
      ctx === null ? null : pickCaption(ctx, i.bank, 0).text,
    );
  });

  it('reuses a template only when every candidate is already a default', () => {
    // prd 3.22.8.7.2: when every candidate is used, reuse is allowed (plain variant 0)
    const i = input(planOf(3), bankOf(['a', 'b']));

    const { entries } = captionsForPlan(i);

    const ids = entries.map((e) => e.generated.templateId);
    expect(new Set(ids.slice(0, 2)).size).toBe(2);
    expect(entries[2]?.defaultIndex).toBe(0);
    expect(ids[2]).toBe(entries[2]?.cycle[0]?.templateId);
  });

  it('walks the summary first, then chapters in publication order', () => {
    // prd 3.22.8.7.2 + prd 3.22.6.6: summary first, carouselOrder within a group
    const plan = planOf(3, true);
    const overrides = makeOverrides({ carouselOrder: ['chapter-3', 'chapter-1'] });
    const bank = bankOf(['a', 'b', 'c'], ['s1', 's2']);

    const { entries } = captionsForPlan(input(plan, bank, overrides));

    expect(entries.map((e) => e.key)).toEqual([SUMMARY_KEY, 'chapter-3', 'chapter-1', 'chapter-2']);
    expect(entries[0]?.context.kind).toBe('summary');
    expect(entries[1]?.defaultIndex).toBe(0);
  });

  it('is deterministic for the same plan, overrides and seed', () => {
    // prd 3.22.8.7.2: deterministic for a given plan + seed
    const i = input(planOf(4, true), bankOf(['a', 'b', 'c', 'd', 'e'], ['s1']));

    expect(captionsForPlan(i)).toEqual(captionsForPlan(input(planOf(4, true), i.bank)));
  });

  it('changes the defaults with the plan seed', () => {
    // prd 3.22.8.5: the cycle start depends on hash(key + seed)
    const bank = bankOf(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    const seeds = [1, 2, 3, 4, 5].map((seed) =>
      defaults(input({ ...planOf(3), seed }, bank)).join(','),
    );

    expect(new Set(seeds).size).toBeGreaterThan(1);
  });

  it('continues the same cycle from the default for variant v > 0', () => {
    // prd 3.22.8.7.2: variant v > 0 continues the cycle from that default
    // Seed 43: fnv1a32(key + seed) mod 3 is 0 for chapter-1 and chapter-2, so chapter-2's plain
    // variant 0 is chapter-1's default and chapter-2 starts one step further.
    const plan = { ...planOf(2), seed: 43 };
    const bank = bankOf(['a', 'b', 'c']);
    const key = 'chapter-2';
    const base = captionsForPlan(input(plan, bank)).byKey.get(key);
    const n = base?.cycle.length ?? 0;
    const at = (v: number): string | null | undefined =>
      captionsForPlan(
        input(plan, bank, makeOverrides({ carousels: { [key]: { caption: { variant: v } } } })),
      ).byKey.get(key)?.generated.templateId;

    expect(n).toBe(3);
    expect(base?.defaultIndex).toBe(1);
    for (let v = 0; v < n; v += 1) {
      expect(at(v)).toBe(base?.cycle[(1 + v) % n]?.templateId);
    }
    expect(at(n)).toBe(at(0));
  });

  it('shows the user text and keeps the generated caption beside it', () => {
    // prd 3.22.8.1: text if present, else the generated variant
    const plan = planOf(2);
    const bank = bankOf(['a', 'b', 'c']);
    const overrides = makeOverrides({
      carousels: { 'chapter-2': { caption: { text: 'Своя подпись', variant: 1 } } },
    });

    const entry = captionsForPlan(input(plan, bank, overrides)).byKey.get('chapter-2');

    expect(entry).toMatchObject({ text: 'Своя подпись', edited: true });
    expect(entry?.generated).toEqual(entry === undefined ? null : planCaptionVariant(entry, 1));
  });

  it('never changes other carousels when one carousel has a variant or a text', () => {
    // prd 3.22.8.7.2: only defaults (variant 0) reserve templates
    const plan = planOf(4);
    const bank = bankOf(['a', 'b', 'c', 'd', 'e']);
    const overrides = makeOverrides({
      carousels: { 'chapter-1': { caption: { variant: 2 } }, 'chapter-2': { caption: { text: 'x' } } },
    });

    const plain = captionsForPlan(input(plan, bank)).entries;
    const edited = captionsForPlan(input(plan, bank, overrides)).entries;

    expect(edited.slice(2).map((e) => e.text)).toEqual(plain.slice(2).map((e) => e.text));
    expect(edited.map((e) => e.defaultIndex)).toEqual(plain.map((e) => e.defaultIndex));
  });

  it('captions carousels excluded from save and keeps the others unchanged', () => {
    // prd 3.22.8.7.2 (choice): excluded carousels keep their place in the walk
    const plan = planOf(3);
    const bank = bankOf(['a', 'b', 'c', 'd']);
    const overrides = makeOverrides({
      carousels: { 'chapter-1': { excludedFromExport: true } },
    });

    const plain = captionsForPlan(input(plan, bank)).entries.map((e) => e.text);
    const excluded = captionsForPlan(input(plan, bank, overrides)).entries.map((e) => e.text);

    expect(excluded).toEqual(plain);
  });

  it('falls back when no template fits and lets fallbacks repeat', () => {
    // prd 3.22.8.5: no candidate → fallback caption
    const { entries } = captionsForPlan(input(planOf(2), bankOf([])));

    expect(entries.map((e) => [e.defaultIndex, e.generated.templateId])).toEqual([
      [0, null],
      [0, null],
    ]);
    expect(entries[0]?.text).toBe('📍 Istanbul, 14 мая');
  });

  it('looks up the displayed caption by key and returns null for an unknown key', () => {
    // prd 3.22.8.1
    const captions = captionsForPlan(input(planOf(2), bankOf(['a', 'b'])));

    expect(planCaptionText(captions, 'chapter-2')).toBe(captions.byKey.get('chapter-2')?.text);
    expect(planCaptionText(captions, 'nope')).toBeNull();
  });
});

describe('captionsForPlan with the real phrase bank', () => {
  const BANK = JSON.parse(
    readFileSync(`${import.meta.dirname}/../../assets/captions/ru.json`, 'utf8'),
  ) as CaptionBank;

  it('gives distinct defaults to many carousels of the same scene and day part', () => {
    // prd 3.22.8.7.2: T59 found the single tier-0 template repeated; the walk spreads them
    const plan = planOf(6);
    const i = input(plan, BANK);
    const candidates = captionCycle(
      captionContext({ ...i, key: 'chapter-1' }) ?? {
        key: '',
        seed: 0,
        kind: 'chapter',
        scene: 'any',
        people: false,
        coverWallMs: 0,
        place: null,
        tripDays: 1,
      },
      BANK,
    ).length;

    const ids = defaults(i);

    expect(candidates).toBeGreaterThanOrEqual(6);
    expect(new Set(ids).size).toBe(6);
  });
});
