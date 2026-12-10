// Test-only Node access: reads the shipped phrase bank.
// eslint-disable-next-line no-restricted-imports -- the real phrase bank lives in packages/assets
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  CAPTION_SCENE_LABELS,
  CAPTION_SLOT_NAMES,
  type CaptionBank,
  type CaptionContext,
  captionCandidateTiers,
  captionContext,
  captionDayPart,
  captionFor,
  type CaptionItem,
  captionStyleViolations,
  carouselScene,
  carouselSceneDetail,
  countEmoji,
  fallbackCaption,
  fillSlots,
  fnv1a32,
  formatCaptionDate,
  formatCaptionDays,
  formatDayPart,
  generateCaption,
  isCaptionStyleValid,
  pickCaption,
  safeParsePlanOverrides,
  type CaptionScene,
  type CaptionTemplate,
  type SceneLabel,
  type SceneModel,
  SUMMARY_KEY,
  type TripPlan,
} from '../src/index';
import {
  makeChapter,
  makeFaces,
  makeFeatures,
  makeOverrides,
  makePlan,
  makeSummary,
} from './factories';

// ---------- helpers ----------

const DIM = CAPTION_SCENE_LABELS.length;

/** 2025-05-14 at a local hour, as wall-time ms. */
function mayWall(hour: number, day = 14): number {
  return Date.UTC(2025, 4, day, hour, 30);
}

/** Identity prompt matrix: label i ↔ axis i. */
const MODEL: SceneModel = {
  labels: CAPTION_SCENE_LABELS,
  embeddings: CAPTION_SCENE_LABELS.map((_, i) =>
    Array.from({ length: DIM }, (__, k) => (k === i ? 1 : 0)),
  ),
  logitScale: 100,
};

/**
 * Unit embedding whose softmax(100 · e · Pᵀ) over {@link MODEL} equals `probs` (by label; the
 * remaining mass is spread evenly over the other labels).
 */
function embeddingFor(probs: Partial<Record<SceneLabel, number>>): Float32Array {
  const given = Object.values(probs).reduce((a, b) => a + b, 0);
  const restCount = DIM - Object.keys(probs).length;
  const q = CAPTION_SCENE_LABELS.map((l) => probs[l] ?? (1 - given) / restCount);
  const logs = q.map(Math.log);
  // Solve Σ(l_k + C)² = 100² for C so that c_k = (l_k + C) / 100 is a unit vector.
  const s1 = logs.reduce((a, b) => a + b, 0);
  const s2 = logs.reduce((a, b) => a + b * b, 0);
  const c = (-2 * s1 + Math.sqrt(4 * s1 * s1 - 4 * DIM * (s2 - 10_000))) / (2 * DIM);
  return Float32Array.from(logs.map((l) => (l + c) / 100));
}

function ctx(overrides: Partial<CaptionContext> = {}): CaptionContext {
  return {
    key: 'chapter-1',
    seed: 42,
    kind: 'chapter',
    scene: 'any',
    people: false,
    coverWallMs: mayWall(10),
    place: 'Тбилиси',
    tripDays: 5,
    ...overrides,
  };
}

let templateCounter = 0;
function tpl(text: string, overrides: Partial<CaptionTemplate> = {}): CaptionTemplate {
  templateCounter += 1;
  const needs = [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]) as CaptionTemplate['needs'];
  return {
    id: `t${templateCounter}`,
    text,
    kind: 'chapter',
    scene: 'any',
    dayPart: 'any',
    needs: [...new Set(needs)],
    people: false,
    ...overrides,
  };
}

/** Valid filler text (≥ 40 chars, 1 emoji) with a distinguishing tag. */
function body(tag: string): string {
  return `${tag}: тихий день в дороге и много новых кадров 🌿`;
}

// ---------- prd 3.22.8.2 style rules ----------

describe('captionStyleViolations', () => {
  const ok = 'Старый город, узкие улицы и тёплый камень под ногами 🏛️';

  it('accepts a caption that follows every rule when people are absent', () => {
    // prd 3.22.8.2
    expect(captionStyleViolations(ok, { people: false })).toEqual([]);
  });

  it('flags length when the caption is shorter than 40 or longer than 140 code points', () => {
    // prd 3.22.8.2: 40–140 characters
    const short = 'Короткая подпись 🌊';
    const long = `${'а'.repeat(140)} 🌊`;
    const exact40 = `${'а'.repeat(38)} 🌊`;

    expect(captionStyleViolations(short, { people: false })).toEqual(['length']);
    expect(captionStyleViolations(long, { people: false })).toEqual(['length']);
    expect(captionStyleViolations(exact40, { people: false })).toEqual([]);
    expect(captionStyleViolations(short, { people: false, checkLength: false })).toEqual([]);
  });

  it('flags emoji when there are none or more than two', () => {
    // prd 3.22.8.2: exactly 1 or 2 emoji
    const none = 'Старый город, узкие улицы и тёплый камень под ногами';
    const three = `${none} 🏛️🌊🌿`;

    expect(captionStyleViolations(none, { people: false })).toEqual(['emoji']);
    expect(captionStyleViolations(three, { people: false })).toEqual(['emoji']);
  });

  it('counts ZWJ sequences, variation selectors, skin tones and flags as one emoji', () => {
    // prd 3.22.8.2
    expect(countEmoji('👨‍👩‍👧')).toBe(1);
    expect(countEmoji('🏖️')).toBe(1);
    expect(countEmoji('👍🏽')).toBe(1);
    expect(countEmoji('🇬🇪')).toBe(1);
    expect(countEmoji('🌊 и 🐚')).toBe(2);
  });

  it('flags more than one «!», any «?» and any «#»', () => {
    // prd 3.22.8.2
    expect(captionStyleViolations(`${ok}!`, { people: false })).toEqual([]);
    expect(captionStyleViolations(`${ok}!!`, { people: false })).toEqual(['exclamation']);
    expect(captionStyleViolations(`${ok}?`, { people: false })).toEqual(['question']);
    expect(captionStyleViolations(`${ok} #trip`, { people: false })).toEqual(['hashtag']);
  });

  it.each([
    'незабываем',
    'Волшебн',
    'АТМОСФЕРН',
    'окунул',
    'невероятн',
    'потрясающ',
    'райск',
    'сказочн',
    'лучшие моменты',
    'эмоци',
    'впечатлени',
    'делюсь',
    'подписыва',
    'лайк',
    'пишите в комментари',
  ])('flags the banned stem %s case-insensitively', (stem) => {
    // prd 3.22.8.2
    expect(captionStyleViolations(`${ok} ${stem}`, { people: false })).toEqual(['banned']);
  });

  it('flags «мы» and its forms only without people and only as whole words', () => {
    // prd 3.22.8.2: no «мы» unless the carousel has a people slide
    const we = 'Мы гуляли по старому городу до самого вечера 🏛️';
    const nas = 'Город встретил нас тёплым камнем и тишиной 🏛️';
    const soap = 'Мыло, полотенце и море в двух шагах от дома 🌊';

    expect(captionStyleViolations(we, { people: false })).toEqual(['we']);
    expect(captionStyleViolations(nas, { people: false })).toEqual(['we']);
    expect(captionStyleViolations(we, { people: true })).toEqual([]);
    expect(isCaptionStyleValid(soap, { people: false })).toBe(true);
  });
});

// ---------- prd 3.22.8.3 slots ----------

describe('caption slots', () => {
  it('has no clock-time slot', () => {
    // prd 3.22.8.7.1: no clock time in captions — `{time}` is not a slot any more
    expect(CAPTION_SLOT_NAMES).toEqual(['place', 'dayPart', 'date', 'days']);
    expect(fillSlots('{place}, {time}', { place: 'Тбилиси' })).toBeNull();
  });

  it.each([
    [4, 'night', 'ночь'],
    [5, 'morning', 'утро'],
    [11, 'morning', 'утро'],
    [12, 'day', 'день'],
    [16, 'day', 'день'],
    [17, 'evening', 'вечер'],
    [22, 'evening', 'вечер'],
    [23, 'night', 'ночь'],
    [0, 'night', 'ночь'],
  ])('maps hour %i to day part %s («%s»)', (hour, tag, ru) => {
    // prd 3.22.8.3
    expect(captionDayPart(hour)).toBe(tag);
    expect(formatDayPart(hour)).toBe(ru);
  });

  it('formats the date as day and genitive month', () => {
    // prd 3.22.8.3
    expect(formatCaptionDate(mayWall(23))).toBe('14 мая');
    expect(formatCaptionDate(Date.UTC(2025, 0, 1))).toBe('1 января');
  });

  it.each([
    [1, '1 день'],
    [2, '2 дня'],
    [4, '4 дня'],
    [5, '5 дней'],
    [11, '11 дней'],
    [12, '12 дней'],
    [14, '14 дней'],
    [21, '21 день'],
    [22, '22 дня'],
    [111, '111 дней'],
  ])('formats %i days as «%s»', (days, expected) => {
    // prd 3.22.8.3: plural forms
    expect(formatCaptionDays(days)).toBe(expected);
  });

  it('returns null when a used slot has no value', () => {
    expect(fillSlots('{place}, {date}', { date: '14 мая' })).toBeNull();
    expect(fillSlots('{place}, {date}', { place: 'Тбилиси', date: '14 мая' })).toBe(
      'Тбилиси, 14 мая',
    );
    expect(fillSlots('{constructor}', {})).toBeNull();
  });
});

// ---------- prd 3.22.8.4 scene ----------

describe('carouselScene', () => {
  const strong = (label: SceneLabel): Float32Array => embeddingFor({ [label]: 0.9 });

  it('returns the label every slide agrees on', () => {
    // prd 3.22.8.4
    expect(carouselScene([strong('sea'), strong('sea'), strong('sea')], 12, MODEL)).toBe('sea');
  });

  it('returns any when the winning mean is below 0.35 and the label when it is above', () => {
    // prd 3.22.8.4: mean ≥ 0.35
    const below = [embeddingFor({ food: 0.34 }), embeddingFor({ food: 0.34 })];
    const above = [embeddingFor({ food: 0.36 }), embeddingFor({ food: 0.36 })];

    expect(carouselScene(below, 12, MODEL)).toBe('any');
    expect(carouselScene(above, 12, MODEL)).toBe('food');
  });

  it('accepts a label that is the per-slide argmax on exactly 40 % of slides', () => {
    // prd 3.22.8.4: argmax on ≥ 40 % of slides
    const mixed = (other: SceneLabel): Float32Array => embeddingFor({ sea: 0.3, [other]: 0.4 });
    const slides = [
      strong('sea'),
      strong('sea'),
      mixed('mountains'),
      mixed('oldtown'),
      mixed('street'),
    ];

    expect(carouselScene(slides, 12, MODEL)).toBe('sea');
  });

  it('returns any when the label wins on fewer than 40 % of slides', () => {
    // prd 3.22.8.4
    const mixed = (other: SceneLabel): Float32Array => embeddingFor({ sea: 0.3, [other]: 0.4 });
    const others: SceneLabel[] = ['mountains', 'oldtown', 'street', 'nature', 'food'];
    const slides = [strong('sea'), strong('sea'), ...others.map(mixed)];

    expect(carouselScene(slides, 12, MODEL)).toBe('any');
  });

  it.each([
    [19, 'night'],
    [23, 'night'],
    [0, 'night'],
    [5, 'night'],
    [6, 'any'],
    [12, 'any'],
    [18, 'any'],
  ] as const)('gives night at cover hour %i → %s', (hour, expected) => {
    // prd 3.22.8.4: night needs the cover's local hour in 19–5
    expect(carouselScene([strong('night'), strong('night')], hour, MODEL)).toBe(expected);
  });

  it('gives food at an argmax share of exactly 0.6', () => {
    // prd 3.22.8.7.3: food needs argmax share ≥ 0.6
    const mixed = (other: SceneLabel): Float32Array => embeddingFor({ food: 0.3, [other]: 0.4 });
    const slides = [strong('food'), strong('food'), strong('food'), mixed('sea'), mixed('street')];

    expect(carouselSceneDetail(slides, MODEL)).toMatchObject({ best: 'food', argmaxShare: 0.6 });
    expect(carouselScene(slides, 12, MODEL)).toBe('food');
  });

  it('returns any for food at an argmax share of 0.59', () => {
    // prd 3.22.8.7.3: below 0.6 is not enough for food
    const others: SceneLabel[] = ['sea', 'street', 'nature', 'oldtown', 'mountains'];
    const mixed = others.map((o) => embeddingFor({ food: 0.3, [o]: 0.4 }));
    const slides = [
      ...Array.from({ length: 59 }, () => strong('food')),
      ...Array.from({ length: 41 }, (_, i) => mixed[i % mixed.length] ?? strong('food')),
    ];

    const detail = carouselSceneDetail(slides, MODEL);

    expect(detail).toMatchObject({ best: 'food', argmaxShare: 0.59 });
    expect(detail?.mean).toBeGreaterThanOrEqual(0.35);
    expect(carouselScene(slides, 12, MODEL)).toBe('any');
  });

  it.each(['sea', 'food'] as const)(
    'applies the 0.4 share to every scene but food (%s at 40 %%)',
    (label) => {
      // prd 3.22.8.4 (0.4) vs prd 3.22.8.7.3 (food 0.6)
      const mixed = (other: SceneLabel): Float32Array =>
        embeddingFor({ [label]: 0.3, [other]: 0.4 });
      const slides = [
        strong(label),
        strong(label),
        mixed('mountains'),
        mixed('oldtown'),
        mixed('street'),
      ];

      expect(carouselSceneDetail(slides, MODEL)?.argmaxShare).toBe(0.4);
      expect(carouselScene(slides, 12, MODEL)).toBe(label === 'food' ? 'any' : label);
    },
  );

  it('skips slides without an embedding', () => {
    // prd 3.22.8.4
    expect(carouselScene([null, null, null, strong('snow')], 12, MODEL)).toBe('snow');
    expect(carouselScene([null, null], 12, MODEL)).toBe('any');
  });

  it('reports the raw winner without thresholds and null without usable slides', () => {
    // prd 3.22.8.4: the detail is the zero-shot winner before the thresholds
    const weak = [embeddingFor({ food: 0.34 }), embeddingFor({ food: 0.34 }), null];

    const detail = carouselSceneDetail(weak, MODEL);

    expect(detail).toMatchObject({ best: 'food', argmaxShare: 1, slides: 2 });
    expect(detail?.mean).toBeCloseTo(0.34, 3);
    expect(carouselSceneDetail([null], MODEL)).toBeNull();
    expect(carouselSceneDetail([strong('sea')], null)).toBeNull();
  });

  it('returns any without a model and skips embeddings of another dimension', () => {
    expect(carouselScene([strong('sea')], 12, null)).toBe('any');
    expect(carouselScene([new Float32Array(4).fill(0.5)], 12, MODEL)).toBe('any');
  });

  it('gives the same scene with a flat Float32Array prompt matrix', () => {
    const flatModel: SceneModel = {
      ...MODEL,
      embeddings: new Float32Array(DIM * DIM).map((_, i) =>
        Math.floor(i / DIM) === i % DIM ? 1 : 0,
      ),
    };

    expect(carouselScene([strong('mountains')], 12, flatModel)).toBe('mountains');
  });
});

// ---------- context ----------

describe('captionContext', () => {
  type ItemSpec = {
    faces?: number;
    embedding?: Float32Array | null;
    at?: number;
    tz?: number | null;
  };

  function itemsFor(
    plan: TripPlan,
    spec: (id: string) => ItemSpec = () => ({}),
  ): Map<string, CaptionItem> {
    const map = new Map<string, CaptionItem>();
    for (const c of plan.chapters) {
      [...c.itemIds, ...c.videoIds].forEach((id, i) => {
        const s = spec(id);
        map.set(id, {
          capturedAt: s.at ?? c.dateFrom + i * 60_000,
          tzOffsetMin: s.tz === undefined ? 0 : s.tz,
          features: makeFeatures({
            embedding: s.embedding ?? null,
            faces:
              s.faces === undefined
                ? null
                : makeFaces({
                    boxes: Array.from({ length: s.faces }, () => ({ x: 0, y: 0, w: 0.1, h: 0.1 })),
                  }),
          }),
        });
      });
    }
    return map;
  }

  const plan = makePlan({
    chapters: [
      makeChapter(1, { dateFrom: Date.UTC(2025, 4, 14, 6) }),
      makeChapter(2, {
        dateFrom: Date.UTC(2025, 4, 16, 9),
        overrides: { place: { name: null, country: 'Грузия' } },
      }),
      makeChapter(3, { dateFrom: Date.UTC(2025, 4, 18, 9), overrides: { place: null } }),
      makeChapter(4, { dateFrom: Date.UTC(2025, 4, 18, 15), photoCount: 2 }),
    ],
  });
  const base = { plan, fallbackOffsetMin: 0, sceneModel: MODEL } as const;

  it('allows people only when ≥ 2 slides have ≥ 1 face', () => {
    // prd 3.22.8.2: faces ≥ 1 on ≥ 2 slides
    const one = itemsFor(plan, (id) => (id === 'ch1-p1' ? { faces: 3 } : { faces: 0 }));
    const two = itemsFor(plan, (id) => (id === 'ch1-p1' || id === 'ch1-p3' ? { faces: 1 } : {}));

    expect(captionContext({ ...base, key: 'chapter-1', items: one })?.people).toBe(false);
    expect(captionContext({ ...base, key: 'chapter-1', items: two })?.people).toBe(true);
  });

  it('uses the city, else the country, else no place', () => {
    // prd 3.22.8.3, prd 3.6.4
    const items = itemsFor(plan);

    expect(captionContext({ ...base, key: 'chapter-1', items })?.place).toBe('Istanbul');
    expect(captionContext({ ...base, key: 'chapter-2', items })?.place).toBe('Грузия');
    expect(captionContext({ ...base, key: 'chapter-3', items })?.place).toBeNull();
  });

  it('uses the cover item offset for the cover wall time', () => {
    // prd 3.22.8.3: time of the cover in its local wall time
    const items = itemsFor(plan, (id) => (id === 'ch1-p1' ? { tz: 240 } : {}));

    const c = captionContext({ ...base, key: 'chapter-1', items });

    expect(c?.coverWallMs).toBe(Date.UTC(2025, 4, 14, 10));
  });

  it('builds the summary context with the most frequent country and the trip length', () => {
    // prd 3.22.8.3: {days} = trip length in calendar days
    const withSummary: TripPlan = { ...plan, summary: makeSummary(plan.chapters) };
    const items = itemsFor(withSummary);

    const c = captionContext({ ...base, plan: withSummary, key: SUMMARY_KEY, items });

    expect(c).toMatchObject({ kind: 'summary', place: 'TR', tripDays: 5, seed: 42 });
  });

  it('returns null for an unknown key or a chapter without a carousel', () => {
    const items = itemsFor(plan);

    expect(captionContext({ ...base, key: 'nope', items })).toBeNull();
    expect(captionContext({ ...base, key: 'chapter-4', items })).toBeNull();
    expect(captionContext({ ...base, key: SUMMARY_KEY, items })).toBeNull();
  });

  it('derives the scene from the slide embeddings', () => {
    // prd 3.22.8.4
    const items = itemsFor(plan, () => ({ embedding: embeddingFor({ mountains: 0.9 }) }));

    expect(captionContext({ ...base, key: 'chapter-1', items })?.scene).toBe('mountains');
  });

  it('falls back to the chapter start and the browser offset when the cover item is unknown', () => {
    const c = captionContext({
      ...base,
      key: 'chapter-1',
      items: new Map(),
      fallbackOffsetMin: 60,
    });

    expect(c?.coverWallMs).toBe(Date.UTC(2025, 4, 14, 7));
    expect(c?.tripDays).toBe(1); // chapters skip the whole-trip day count
    expect(c?.people).toBe(false);
    expect(c?.scene).toBe('any');
  });
});

// ---------- prd 3.22.8.5 generation ----------

describe('generateCaption', () => {
  it('hashes with FNV-1a 32-bit', () => {
    expect(fnv1a32('')).toBe(0x811c9dc5);
    expect(fnv1a32('a')).toBe(0xe40c292c);
    expect(fnv1a32('foobar')).toBe(0xbf9cf968);
  });

  it('never picks {place} templates when there is no place', () => {
    // prd 3.22.8.5: no place → no {place} templates
    const bank: CaptionBank = {
      templates: [tpl(`{place}. ${body('A')}`), tpl(body('B')), tpl(`{place}, ${body('C')}`)],
    };

    const texts = [0, 1, 2, 3].map((v) => generateCaption(ctx({ place: null }), bank, v));

    expect(new Set(texts)).toEqual(new Set([body('B')]));
  });

  it('skips summary templates whose minDays exceeds the trip length', () => {
    // prd 3.22.8.3: minDays (summary only)
    const bank: CaptionBank = {
      templates: [
        tpl(body('long'), { kind: 'summary', minDays: 2 }),
        tpl(body('any'), { kind: 'summary' }),
      ],
    };
    const summary = ctx({ key: SUMMARY_KEY, kind: 'summary' });

    expect(
      captionCandidateTiers({ ...summary, tripDays: 1 }, bank)
        .flat()
        .map((c) => c.text),
    ).toEqual([body('any')]);
    expect(captionCandidateTiers({ ...summary, tripDays: 2 }, bank).flat()).toHaveLength(2);
  });

  it('uses people templates only when the people condition holds', () => {
    // prd 3.22.8.2
    const bank: CaptionBank = { templates: [tpl(body('P'), { people: true }), tpl(body('N'))] };

    expect(captionCandidateTiers(ctx({ people: false }), bank).flat()).toHaveLength(1);
    expect(captionCandidateTiers(ctx({ people: true }), bank).flat()).toHaveLength(2);
  });

  it('filters by kind, exact scene or any, exact day part or any', () => {
    // prd 3.22.8.5
    const bank: CaptionBank = {
      templates: [
        tpl(body('sea-morning'), { scene: 'sea', dayPart: 'morning' }),
        tpl(body('food'), { scene: 'food' }),
        tpl(body('evening'), { dayPart: 'evening' }),
        tpl(body('summary'), { kind: 'summary' }),
        tpl(body('plain')),
      ],
    };

    const texts = captionCandidateTiers(ctx({ scene: 'sea', coverWallMs: mayWall(8) }), bank)
      .flat()
      .map((c) => c.text);

    expect(texts).toEqual([body('sea-morning'), body('plain')]);
  });

  it('ranks exact scene first, then exact day part, and cycles variants through the tiers', () => {
    // prd 3.22.8.5: tiers + variant cycle
    const bank: CaptionBank = {
      templates: [
        tpl(body('any-1')),
        tpl(body('dp-1'), { dayPart: 'morning' }),
        tpl(body('scene-1'), { scene: 'sea' }),
        tpl(body('both-1'), { scene: 'sea', dayPart: 'morning' }),
        tpl(body('scene-2'), { scene: 'sea' }),
        tpl(body('dp-2'), { dayPart: 'morning' }),
        tpl(body('scene-3'), { scene: 'sea' }),
      ],
    };
    const c = ctx({ scene: 'sea', coverWallMs: mayWall(8) });
    const tag = (v: number): string => generateCaption(c, bank, v).split(':')[0] ?? '';

    const tiers = captionCandidateTiers(c, bank).map((t) => t.map((x) => x.text.split(':')[0]));
    const picked = [0, 1, 2, 3, 4, 5, 6].map(tag);

    expect(tiers).toEqual([
      ['both-1'],
      ['scene-1', 'scene-2', 'scene-3'],
      ['dp-1', 'dp-2'],
      ['any-1'],
    ]);
    expect(picked[0]).toBe('both-1');
    expect(new Set(picked.slice(1, 4))).toEqual(new Set(['scene-1', 'scene-2', 'scene-3']));
    expect(new Set(picked.slice(4, 6))).toEqual(new Set(['dp-1', 'dp-2']));
    expect(picked[6]).toBe('any-1');
    expect(tag(7)).toBe(picked[0]);
    expect(tag(8)).toBe(picked[1]);
  });

  it('starts each tier at hash(key + seed) mod n', () => {
    // prd 3.22.8.5
    const bank: CaptionBank = { templates: ['a', 'b', 'c', 'd', 'e'].map((t) => tpl(body(t))) };
    const c = ctx({ key: 'chapter-7', seed: 9 });

    const expected = body(['a', 'b', 'c', 'd', 'e'][fnv1a32('chapter-79') % 5] ?? '');

    expect(generateCaption(c, bank, 0)).toBe(expected);
  });

  it('is deterministic for the same context and variant', () => {
    // prd 3.22.8.5
    const bank: CaptionBank = { templates: ['a', 'b', 'c', 'd', 'e'].map((t) => tpl(body(t))) };

    expect(generateCaption(ctx(), bank, 3)).toBe(generateCaption(ctx(), bank, 3));
    expect(pickCaption(ctx(), bank, 3)).toEqual(pickCaption({ ...ctx() }, bank, 3));
  });

  it('fills slots with real data', () => {
    // prd 3.22.8.3
    const bank: CaptionBank = {
      templates: [tpl('{place}, {date}: на улице {dayPart} и тихо, и никуда не надо 🌿')],
    };

    expect(generateCaption(ctx({ coverWallMs: mayWall(19) }), bank, 0)).toBe(
      'Тбилиси, 14 мая: на улице вечер и тихо, и никуда не надо 🌿',
    );
  });

  it('fills {days} only for the summary', () => {
    // prd 3.22.8.3
    const bank: CaptionBank = {
      templates: [
        tpl(`{days} в дороге, ${body('s')}`, { kind: 'summary' }),
        tpl(`{days} в дороге, ${body('c')}`),
      ],
    };

    expect(generateCaption(ctx({ kind: 'summary', tripDays: 21 }), bank, 0)).toBe(
      `21 день в дороге, ${body('s')}`,
    );
    expect(captionCandidateTiers(ctx(), bank)).toEqual([]);
  });

  it('skips a filled caption that breaks the style rules', () => {
    // prd 3.22.8.5: a filled caption that breaks 8.2 is skipped
    const long = `{place}. ${'а'.repeat(100)} 🌿`;
    const bank: CaptionBank = { templates: [tpl(long), tpl(body('ok'))] };

    expect(
      captionCandidateTiers(ctx({ place: 'Санкт-Петербург-на-Неве-и-ещё-длиннее' }), bank).flat(),
    ).toHaveLength(1);
    expect(captionCandidateTiers(ctx({ place: 'Рим' }), bank).flat()).toHaveLength(2);
  });

  it('falls back to «📍 {place}, {date}» or «📷 {date}» when no candidate remains', () => {
    // prd 3.22.8.5: fallback
    const empty: CaptionBank = { templates: [] };

    expect(pickCaption(ctx(), empty, 0)).toEqual({ text: '📍 Тбилиси, 14 мая', templateId: null });
    expect(generateCaption(ctx({ place: null }), empty, 5)).toBe('📷 14 мая');
  });

  it('produces a fallback that passes every style rule except length', () => {
    // prd 3.22.8.5: fallback always valid (exempt from the length rule)
    for (const place of [null, 'Тбилиси']) {
      const text = fallbackCaption(ctx({ place }));

      expect(captionStyleViolations(text, { people: false, checkLength: false })).toEqual([]);
    }
  });
});

describe('captionFor', () => {
  const bank: CaptionBank = { templates: ['a', 'b', 'c'].map((t) => tpl(body(t))) };

  it('returns the user text when present', () => {
    // prd 3.22.8.1
    expect(captionFor(ctx(), bank, { text: 'Своя подпись', variant: 2 })).toBe('Своя подпись');
  });

  it('returns the generated variant, default 0', () => {
    // prd 3.22.8.1
    expect(captionFor(ctx(), bank, undefined)).toBe(generateCaption(ctx(), bank, 0));
    expect(captionFor(ctx(), bank, { variant: 2 })).toBe(generateCaption(ctx(), bank, 2));
  });
});

describe('CarouselOverride.caption schema', () => {
  const parse = (caption: unknown): boolean =>
    safeParsePlanOverrides({ ...makeOverrides(), carousels: { 'chapter-1': { caption } } }).ok;

  it('accepts text of 1..2200 chars and an int variant ≥ 0', () => {
    // prd 3.22.8.1
    expect(parse({ text: 'a', variant: 0 })).toBe(true);
    expect(parse({ text: 'a'.repeat(2200) })).toBe(true);
    expect(parse({ variant: 7 })).toBe(true);
    expect(parse({})).toBe(true);
  });

  it('rejects empty or too long text and negative or fractional variants', () => {
    // prd 3.22.8.1
    expect(parse({ text: '' })).toBe(false);
    expect(parse({ text: 'a'.repeat(2201) })).toBe(false);
    expect(parse({ variant: -1 })).toBe(false);
    expect(parse({ variant: 1.5 })).toBe(false);
  });
});

// ---------- real phrase bank ----------

describe('real phrase bank ru', () => {
  const BANK = JSON.parse(
    readFileSync(`${import.meta.dirname}/../../assets/captions/ru.json`, 'utf8'),
  ) as CaptionBank;

  /** Independent oracle of prd 3.22.8.2 (grapheme emoji count via Intl.Segmenter). */
  function oracleValid(text: string, people: boolean): boolean {
    const segments = [...new Intl.Segmenter('ru', { granularity: 'grapheme' }).segment(text)];
    const emoji = segments.filter((s) => /\p{Extended_Pictographic}/u.test(s.segment)).length;
    const lower = text.toLowerCase();
    const length = [...text].length;
    return (
      length >= 40 &&
      length <= 140 &&
      emoji >= 1 &&
      emoji <= 2 &&
      text.split('!').length <= 2 &&
      !/[?#{}]/.test(text) &&
      ![
        'незабываем',
        'волшебн',
        'атмосферн',
        'окунул',
        'невероятн',
        'потрясающ',
        'райск',
        'сказочн',
        'лучшие моменты',
        'эмоци',
        'впечатлени',
        'делюсь',
        'подписыва',
        'лайк',
        'пишите в комментари',
      ].some((s) => lower.includes(s)) &&
      (people || !/(?<!\p{L})(мы|нас|нам|нами)(?!\p{L})/iu.test(text))
    );
  }

  const scenes: CaptionScene[] = [...CAPTION_SCENE_LABELS, 'any'];
  const hours = [0, 4, 5, 9, 12, 15, 17, 21, 23];
  const grid: CaptionContext[] = [];
  for (const kind of ['chapter', 'summary'] as const)
    for (const scene of scenes)
      for (const hour of hours)
        for (const people of [false, true])
          for (const place of [null, 'Рим', 'Санкт-Петербург'])
            for (const tripDays of kind === 'summary' ? [1, 2, 14, 21] : [3])
              grid.push(
                ctx({
                  key: kind === 'summary' ? SUMMARY_KEY : `chapter-${hour}`,
                  kind,
                  scene,
                  people,
                  place,
                  tripDays,
                  coverWallMs: mayWall(hour),
                }),
              );

  it('has no clock-time slot in any template', () => {
    // prd 3.22.8.7.1: no {time} anywhere in the bank
    for (const t of BANK.templates) {
      expect(t.text, t.id).not.toContain('{time}');
      expect(t.needs as ReadonlyArray<string>, t.id).not.toContain('time');
    }
  });

  it('generates only captions that pass the style rules over a grid of contexts', () => {
    // prd 3.22.8.2, prd 3.22.8.5: every generated caption passes the style rules
    const bad: string[] = [];
    for (const c of grid) {
      for (const { text, templateId } of captionCandidateTiers(c, BANK).flat()) {
        if (!oracleValid(text, c.people)) bad.push(`${templateId ?? ''}: ${text}`);
      }
    }

    expect(bad).toEqual([]);
  });

  it('cycles through every candidate once over the first n variants', () => {
    // prd 3.22.8.5: «Другой вариант» walks all candidates, then wraps
    for (const c of grid.filter((_, i) => i % 7 === 0)) {
      const candidates = captionCandidateTiers(c, BANK)
        .flat()
        .map((x) => x.text);
      const texts = candidates.map((_, v) => generateCaption(c, BANK, v));

      expect(new Set(texts)).toEqual(new Set(candidates));
      if (texts.length > 0) expect(generateCaption(c, BANK, texts.length)).toBe(texts[0]);
    }
  });

  it('finds a template (not the fallback) for every scene and hour of a chapter with a place', () => {
    for (const c of grid.filter((g) => g.kind === 'chapter' && g.place !== null)) {
      expect(pickCaption(c, BANK, 0).templateId).not.toBeNull();
    }
  });

  it('prefers a template of the exact scene when the bank has one', () => {
    // prd 3.22.8.5: exact scene first
    for (const scene of CAPTION_SCENE_LABELS) {
      const picked = pickCaption(ctx({ scene, coverWallMs: mayWall(12) }), BANK, 0).templateId;
      const template = BANK.templates.find((t) => t.id === picked);

      expect(template?.scene).toBe(scene);
    }
  });
});
