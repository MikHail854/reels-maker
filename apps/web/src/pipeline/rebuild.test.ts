import {
  ANALYSIS_VERSION,
  EMPTY_PLAN_OVERRIDES,
  HIST_BINS,
  type ItemFeatures,
  type MediaItem,
  parseTripSettings,
  type PlanOverrides,
  safeParseTripPlan,
  SEED_MAX,
  type TripSettingsInput,
} from '@trip-pack/core';
import type { IngestResult } from '@trip-pack/media-web';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { needsReingest, randomSeed, rebuild, withOverrides } from './rebuild';
import { planOf, type TripSession } from './session';

const DAY_MS = 86_400_000;
const BASE_MS = Date.UTC(2026, 6, 14, 8);
const EMBEDDING_DIM = 16;

afterEach(() => {
  vi.restoreAllMocks();
});

/** Distinct, valid features for item `n` (no near-duplicates: items are 10 min apart anyway). */
function features(n: number): ItemFeatures {
  const embedding = new Float32Array(EMBEDDING_DIM);
  embedding[n % EMBEDDING_DIM] = 1;
  return {
    analysisVersion: ANALYSIS_VERSION,
    dHash: (BigInt(n + 1) * 0x9e37_79b9_7f4a_7c15n) & ((1n << 64n) - 1n),
    hist: new Float32Array(HIST_BINS).fill(1 / HIST_BINS),
    embedding,
    aesthetic: 3 + (4 * (n % 10)) / 10, // raw LAION score (prd 3.15.1)
    aestheticPrompt: 0.5, // prd 3.16.4
    zeroShot: { travel: 0.9, screenshot: 0.03, document: 0.04, accidental: 0.03 },
    subject: null,
    sharpness: 100 + (n % 50),
    sharpnessTileMax: 200 + (n % 50),
    exposure: 0.7,
    colorfulness: 0.4,
    faces: { count: 0, boxes: [], smile: 0, eyesOpen: 0, jawOpen: 0, identities: [] },
  };
}

/** `perDay` photos on each of `days` days, 10 min apart from 08:00 UTC, local = UTC. */
function photos(days: number, perDay: number): MediaItem[] {
  const out: MediaItem[] = [];
  for (let d = 0; d < days; d++) {
    for (let i = 0; i < perDay; i++) {
      const n = out.length;
      out.push({
        id: `trip/IMG_${String(n)}.jpg:1:0`,
        kind: 'photo',
        format: 'jpeg',
        fileName: `IMG_${String(n)}.jpg`,
        relativePath: `trip/IMG_${String(n)}.jpg`,
        sizeBytes: 1,
        width: 4000,
        height: 3000,
        capturedAt: BASE_MS + d * DAY_MS + i * 600_000,
        capturedAtSource: 'exif',
        tzOffsetMin: 0,
        gps: null,
        device: 'Cam',
        features: features(n),
      });
    }
  }
  return out;
}

function session(
  items: ReadonlyArray<MediaItem>,
  settings: TripSettingsInput = { seed: 1, carouselSize: 10 },
  overrides: PlanOverrides = EMPTY_PLAN_OVERRIDES,
  droppedOverLimitCount = 0,
): TripSession {
  const ingest: IngestResult = {
    items,
    files: new Map(),
    excluded: [],
    undated: [],
    itemErrors: [],
    warnings: [],
    skippedOtherCount: 0,
    skippedSystemCount: 0,
    droppedOverLimitCount,
  };
  const parsed = parseTripSettings(settings);
  const input = {
    settings: parsed,
    ingest,
    items,
    analysisExcluded: [],
    geo: null,
    offsetResolver: () => 0,
    overrides,
  };
  return {
    ...input,
    ...planOf(input),
    ingestRange: parsed.dateRange,
    tripKey: 'trip-key',
    warnings: [],
    itemErrors: [],
    posterErrors: [],
    stats: { fromCache: items.length, tier1: 0, tier2: 0 },
  };
}

function rebuilt(result: ReturnType<typeof rebuild>): TripSession {
  if (result.kind !== 'rebuilt') throw new Error(`expected a rebuild, got ${result.kind}`);
  return result.session;
}

const day = (d: number) => ({
  fromWallMs: BASE_MS - 8 * 3_600_000 + d * DAY_MS,
  toWallMs: BASE_MS - 8 * 3_600_000 + (d + 1) * DAY_MS - 1,
});

describe('needsReingest', () => {
  it('returns false when the files were ingested without a date range', () => {
    expect(needsReingest(null, day(0))).toBe(false);
  });

  it('returns false when the new range lies inside the ingested range (prd 3.9.4)', () => {
    expect(needsReingest({ fromWallMs: 0, toWallMs: 100 }, { fromWallMs: 10, toWallMs: 90 })).toBe(
      false,
    );
  });

  it('returns true when the new range reaches outside the ingested range or is cleared', () => {
    const ingested = { fromWallMs: 10, toWallMs: 90 };

    expect(needsReingest(ingested, { fromWallMs: 0, toWallMs: 90 })).toBe(true);
    expect(needsReingest(ingested, { fromWallMs: 10, toWallMs: 100 })).toBe(true);
    expect(needsReingest(ingested, null)).toBe(true);
  });
});

describe('rebuild', () => {
  it('changes the carousel size and keeps the overrides when carouselSize changes (prd 3.9.4)', () => {
    const overrides: PlanOverrides = {
      ...EMPTY_PLAN_OVERRIDES,
      carousels: { 'chapter:trip/IMG_0.jpg:1:0': { title: 'Мой день' } },
    };
    const s = session(photos(2, 8), { seed: 1, carouselSize: 10 }, overrides);

    const next = rebuilt(rebuild(s, { carouselSize: 3 }));

    const first = next.applied.plan.chapters[0];
    expect(first?.carousel?.slides).toHaveLength(3);
    expect(first?.title).toBe('Мой день');
    expect(next.overrides).toBe(overrides);
    expect(next.items).toBe(s.items); // no re-analysis: the same feature objects
  });

  it('echoes the new look and seed into the plan (prd 2.3, 3.11.4)', () => {
    const s = session(photos(2, 8));

    const next = rebuilt(rebuild(s, { look: 'film', seed: 42 }));

    expect(next.plan.look).toBe('film');
    expect(next.plan.seed).toBe(42);
  });

  it('echoes the new format into the plan and keeps the overrides when the format changes (prd 3.22.3)', () => {
    const overrides: PlanOverrides = {
      ...EMPTY_PLAN_OVERRIDES,
      carousels: { 'chapter:trip/IMG_0.jpg:1:0': { title: 'Мой день' } },
    };
    const s = session(photos(2, 8), { seed: 1, carouselSize: 10 }, overrides);

    const next = rebuilt(rebuild(s, { format: 'original' }));

    expect(next.settings.format).toBe('original');
    expect(next.plan.format).toBe('original');
    expect(next.applied.plan.chapters[0]?.title).toBe('Мой день');
    expect(next.overrides).toBe(overrides);
    expect(next.items).toBe(s.items); // no re-analysis
  });

  it('marks items outside a narrower date range out_of_range without re-ingest (prd 3.1.7, 3.9.4)', () => {
    const s = session(photos(2, 8));

    const next = rebuilt(rebuild(s, { dateRange: day(1) }));

    const outOfRange = next.plan.excluded.filter((e) => e.reason === 'out_of_range');
    expect(outOfRange).toHaveLength(8);
    expect(next.plan.chapters.flatMap((c) => c.itemIds)).toHaveLength(8);
    expect(safeParseTripPlan(next.plan).ok).toBe(true);
  });

  it('asks for a re-ingest when the new range reaches beyond the ingested one', () => {
    const s = session(photos(2, 8), { seed: 1, dateRange: day(1) });

    const result = rebuild(s, { dateRange: null });

    expect(result.kind).toBe('reingest');
    expect(result.kind === 'reingest' && result.settings.dateRange).toBeNull();
  });

  it('asks for a re-ingest when files were dropped over the limit and the range changes (prd 3.1.3)', () => {
    const s = session(photos(3, 8), { seed: 1 }, EMPTY_PLAN_OVERRIDES, 5);

    const narrowed = rebuild(s, { dateRange: day(1) });
    const sameRange = rebuild(s, { carouselSize: 8 });

    expect(narrowed.kind).toBe('reingest');
    expect(sameRange.kind).toBe('rebuilt');
  });

  it('answers invalid without logging when the settings are invalid', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const s = session(photos(1, 4));

    const result = rebuild(s, {
      carouselSize: 99,
    });
    const reversed = rebuild(s, {
      dateRange: { fromWallMs: day(1).toWallMs, toWallMs: day(1).fromWallMs },
    });

    expect(result.kind).toBe('invalid');
    expect(reversed.kind).toBe('invalid');
    expect(log).not.toHaveBeenCalled();
  });

  it('rebuilds a 3000-photo trip within 2 s (prd §5)', () => {
    const s = session(photos(10, 300));
    const started = performance.now();

    rebuilt(rebuild(s, { seed: 99 }));

    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('withOverrides', () => {
  it('applies new overrides to the effective plan without touching the features (prd 2.3)', () => {
    const s = session(photos(1, 6));
    const chapterId = s.plan.chapters[0]?.id ?? '';

    const next = withOverrides(s, {
      ...EMPTY_PLAN_OVERRIDES,
      carousels: { [chapterId]: { excludedFromExport: true } },
    });

    expect(next.applied.skipCarousels).toEqual([chapterId]);
    expect(next.items).toBe(s.items);
  });
});

describe('randomSeed', () => {
  it('returns a uint32 (prd 2.1)', () => {
    const seed = randomSeed();

    expect(Number.isInteger(seed)).toBe(true);
    expect(seed).toBeGreaterThanOrEqual(0);
    expect(seed).toBeLessThanOrEqual(SEED_MAX);
  });
});
