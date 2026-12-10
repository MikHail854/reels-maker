import { parseCaptionBank } from '@trip-pack/assets';
import {
  ANALYSIS_VERSION,
  AppError,
  CAPTION_SCENE_LABELS,
  EMPTY_PLAN_OVERRIDES,
  HIST_BINS,
  type MediaItem,
  parseTripSettings,
  type PlanOverrides,
  type SceneModel,
  SUMMARY_KEY,
} from '@trip-pack/core';
import type { IngestResult } from '@trip-pack/media-web';
import { describe, expect, it } from 'vitest';

import type { CaptionAssets } from '../pipeline/captions';
import { planOf, type TripSession } from '../pipeline/session';
import { setCover } from '../review/edits';
import {
  DEBUG_CAPTION_VARIANTS,
  debugCaptions,
  debugReport,
  type DebugTarget,
  installDebugHook,
  isDebugMode,
} from './debugMode';

const BASE_MS = Date.UTC(2026, 6, 14, 8);

/** `n` analysed photos 10 min apart (features carry a bigint dHash and typed arrays). */
function photos(n: number): MediaItem[] {
  return Array.from({ length: n }, (_, i): MediaItem => {
    const embedding = new Float32Array(8);
    embedding[i % 8] = 1;
    return {
      id: `trip/IMG_${String(i)}.jpg:1:0`,
      kind: 'photo',
      format: 'jpeg',
      fileName: `IMG_${String(i)}.jpg`,
      relativePath: `trip/IMG_${String(i)}.jpg`,
      sizeBytes: 1,
      width: 4000,
      height: 3000,
      capturedAt: BASE_MS + i * 600_000,
      capturedAtSource: 'exif',
      tzOffsetMin: 0,
      gps: null,
      device: 'Cam',
      features: {
        analysisVersion: ANALYSIS_VERSION,
        dHash: BigInt(i + 1) * 0x9e37_79b9n,
        hist: new Float32Array(HIST_BINS).fill(1 / HIST_BINS),
        embedding,
        aesthetic: 3 + (4 * i) / 10, // raw LAION score (prd 3.15.1)
        aestheticPrompt: 0.5, // prd 3.16.4
        zeroShot: { travel: 0.9, screenshot: 0.03, document: 0.04, accidental: 0.03 },
        subject: null,
        sharpness: 100 + i,
        sharpnessTileMax: 200 + i,
        exposure: 0.7,
        colorfulness: 0.4,
        faces: { count: 0, boxes: [], smile: 0, eyesOpen: 0, jawOpen: 0, identities: [] },
      },
    };
  });
}

const DAY_MS = 86_400_000;

/**
 * `days × perDay` photos: day `d` starts at `BASE_MS + d` days, photos 10 min apart inside a day
 * (one chapter per day), so the plan has several chapter carousels and a summary (prd 3.7b.1).
 */
function multiDayPhotos(days: number, perDay: number): MediaItem[] {
  return photos(days * perDay).map((p, i) => ({
    ...p,
    capturedAt: BASE_MS + Math.floor(i / perDay) * DAY_MS + (i % perDay) * 600_000,
  }));
}

/** `items` with one face on the photos whose id is in `ids` (prd 3.22.8.2 people condition). */
function withFaces(items: ReadonlyArray<MediaItem>, ids: ReadonlyArray<string>): MediaItem[] {
  return items.map((p) => {
    const faces = p.features?.faces;
    if (p.features === null || faces == null || !ids.includes(p.id)) return p;
    return { ...p, features: { ...p.features, faces: { ...faces, count: 1 } } };
  });
}

function session(
  items: ReadonlyArray<MediaItem>,
  overrides: PlanOverrides = EMPTY_PLAN_OVERRIDES,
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
    droppedOverLimitCount: 0,
  };
  const input = {
    settings: parseTripSettings({ seed: 1, carouselSize: 3 }),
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
    ingestRange: null,
    tripKey: 'trip-key',
    warnings: [new AppError('E_STORAGE_QUOTA', 'quota', { details: { reason: 'quota' } })],
    itemErrors: [],
    posterErrors: [],
    stats: { fromCache: 0, tier1: items.length, tier2: items.length },
  };
}

describe('isDebugMode', () => {
  // prd 3.14.2
  it('is on when the query has debug=1', () => {
    expect(isDebugMode('?debug=1')).toBe(true);
    expect(isDebugMode('?x=2&debug=1')).toBe(true);
  });

  it('is off when the flag is absent or has another value', () => {
    expect(isDebugMode('')).toBe(false);
    expect(isDebugMode('?debug=0')).toBe(false);
    expect(isDebugMode('?debug=true')).toBe(false);
  });
});

describe('installDebugHook', () => {
  // prd 3.14.2: without the flag nothing is exposed
  it('exposes nothing when debug mode is off', () => {
    const target: DebugTarget = {};

    const installed = installDebugHook(target, '?foo=1', () => session(photos(4)));

    expect(installed).toBe(false);
    expect('__tripPackDebug' in target).toBe(false);
  });

  it('returns null when debug mode is on but there is no session yet', () => {
    const target: DebugTarget = {};

    installDebugHook(target, '?debug=1', () => null);

    expect(target.__tripPackDebug?.()).toBeNull();
  });

  it('returns the report of the current session when debug mode is on', () => {
    const target: DebugTarget = {};
    const s = session(photos(4));

    installDebugHook(target, '?debug=1', () => s);

    expect(target.__tripPackDebug?.()).toEqual(debugReport(s));
  });
});

describe('debugReport', () => {
  // prd 3.14.2, prd 3.16.1: { version: 2, appAnalysisVersion, settings, stats, warnings, rows, carousels }
  it('holds the format fields and one row per photo', () => {
    const s = session(photos(4));

    const report = debugReport(s);

    expect(report).toMatchObject({
      version: 2,
      appAnalysisVersion: ANALYSIS_VERSION,
      settings: s.settings,
      stats: s.stats,
      warnings: ['E_STORAGE_QUOTA'],
    });
    expect(report.rows.map((r) => r.relativePath)).toEqual(s.items.map((i) => i.relativePath));
  });

  it('explains the effective plan when a carousel edit changed the cover', () => {
    const items = photos(6); // 3 photos at or above the P50 floor build a carousel (prd 3.16.5)
    const chapter = session(items).plan.chapters[0];
    const order = chapter?.carousel?.slides.map((sl) => sl.itemId) ?? [];
    const newCover = order.at(-1) ?? '';
    const edited = session(
      items,
      setCover(EMPTY_PLAN_OVERRIDES, chapter?.id ?? '', order, newCover),
    );

    const report = debugReport(edited);

    expect(order.length).toBeGreaterThan(1);
    expect(report.rows.find((r) => r.itemId === newCover)?.role).toBe('chapter_cover');
    // prd 3.16.1: carousels follow the edited slide order too
    expect(report.carousels.find((c) => c.chapterId === chapter?.id)?.itemIds[0]).toBe(newCover);
  });

  it('survives a JSON round trip unchanged', () => {
    const report = debugReport(session(photos(4)));

    const json = JSON.stringify(report);

    expect(JSON.parse(json)).toEqual(report);
  });
});

/** Scene model whose `sea` row matches every test embedding (others zero): every slide is `sea`. */
const SEA_MODEL: SceneModel = {
  labels: CAPTION_SCENE_LABELS,
  embeddings: CAPTION_SCENE_LABELS.map((l) =>
    Array.from({ length: 8 }, () => (l === 'sea' ? 1 / Math.sqrt(8) : 0)),
  ),
  logitScale: 100,
};

/** Assets with two templates of `kind` (scene and dayPart `any`, no slots). */
function assets(
  sceneModel: SceneModel | null = SEA_MODEL,
  kind: 'chapter' | 'summary' = 'chapter',
): CaptionAssets {
  const template = (id: string, text: string) => ({
    id,
    text,
    kind,
    scene: 'any',
    dayPart: 'any',
    needs: [],
    people: false,
  });
  const bank = parseCaptionBank({
    version: 1,
    templates: [
      template('c1', 'Тихий день у воды, и больше ничего не нужно 🌊'),
      template('c2', 'Немного солнца, немного ветра и длинная прогулка ☀️'),
    ],
  });
  return { bank, sceneModel };
}

describe('debugCaptions', () => {
  // prd 3.22.8 (T59): summary first, then every chapter carousel in plan order, 3 variants each
  it('dumps the summary first and then every chapter carousel with three variants', () => {
    const s = session(multiDayPhotos(3, 8));

    const captions = debugCaptions(s, assets());

    expect(s.applied.plan.summary?.carousel).toBeTruthy();
    const chapterKeys = s.applied.plan.chapters.flatMap((c) => (c.carousel ? [c.id] : []));
    expect(chapterKeys.length).toBeGreaterThanOrEqual(2);
    expect(captions[0]).toMatchObject({ key: SUMMARY_KEY, kind: 'summary' });
    expect(captions.map((c) => c.key)).toEqual([SUMMARY_KEY, ...chapterKeys]);
    for (const c of captions) expect(c.variants).toHaveLength(DEBUG_CAPTION_VARIANTS);
  });

  // prd 3.22.8.4: scene from the injected matrix, with the raw winner and its share
  it('reports the detected scene and its mean probability when every slide matches one label', () => {
    const s = session(photos(12));

    const chapter = debugCaptions(s, assets()).find((c) => c.kind === 'chapter');

    expect(chapter?.scene).toBe('sea');
    expect(chapter?.sceneDetail).toMatchObject({ best: 'sea', argmaxShare: 1 });
    expect(chapter?.sceneDetail?.mean).toBeGreaterThan(0.99);
  });

  it('reports scene any without detail when the scene model is missing', () => {
    const s = session(photos(12));

    const chapter = debugCaptions(s, assets(null)).find((c) => c.kind === 'chapter');

    expect(chapter?.scene).toBe('any');
    expect(chapter?.sceneDetail).toBeNull();
  });

  it('reports no scene detail when no slide has an embedding', () => {
    const items = photos(12).map((p) =>
      p.features === null ? p : { ...p, features: { ...p.features, embedding: null } },
    );
    const s = session(items);

    const chapter = debugCaptions(s, assets()).find((c) => c.kind === 'chapter');

    expect(chapter?.scene).toBe('any');
    expect(chapter?.sceneDetail).toBeNull();
  });

  // prd 3.22.8.5: variants cycle over the candidates, all pass the style rules (prd 3.22.8.2)
  it('cycles template variants and finds no style violation', () => {
    const s = session(photos(12));

    const chapter = debugCaptions(s, assets()).find((c) => c.kind === 'chapter');

    const ids = chapter?.variants.map((v) => v.templateId) ?? [];
    expect(new Set(ids.slice(0, 2))).toEqual(new Set(['c1', 'c2']));
    expect(ids[2]).toBe(ids[0]);
    expect(chapter?.tierSizes).toEqual([2]);
    expect(chapter?.variants.flatMap((v) => v.violations)).toEqual([]);
  });

  // prd 3.22.8.7.2: the dump goes through captionsForPlan — no repeated default within the plan
  it('gives the first two chapters different default templates', () => {
    const s = session(multiDayPhotos(3, 8));

    const chapters = debugCaptions(s, assets()).filter((c) => c.kind === 'chapter');

    const defaults = chapters.slice(0, 2).map((c) => c.variants[0]?.templateId);
    expect(new Set(defaults)).toEqual(new Set(['c1', 'c2']));
    expect(chapters[1]?.variants[1]?.templateId).toBe(chapters[0]?.variants[0]?.templateId);
  });

  // prd 3.22.8.5: no candidate → fallback caption, exempt from the length rule
  it('marks the fallback caption with a null template id when no template fits', () => {
    const s = session(photos(12));

    const chapter = debugCaptions(s, assets(SEA_MODEL, 'summary')).find(
      (c) => c.kind === 'chapter',
    );

    expect(chapter?.variants[0]?.templateId).toBeNull();
    expect(chapter?.variants[0]?.text.startsWith('📷 ')).toBe(true);
    expect(chapter?.variants[0]?.violations).toEqual([]);
    expect(chapter?.tierSizes).toEqual([]);
  });
});

describe('debugCaptions people condition', () => {
  /** Bank with one «мы» template that needs the people condition (prd 3.22.8.2). */
  const peopleAssets = (): CaptionAssets => ({
    sceneModel: null,
    bank: parseCaptionBank({
      version: 1,
      templates: [
        {
          id: 'we',
          text: 'Мы здесь, и больше ничего не нужно для хорошего дня 🌿',
          kind: 'chapter',
          scene: 'any',
          dayPart: 'any',
          needs: [],
          people: true,
        },
      ],
    }),
  });

  /** First chapter carousel of a single-day session whose first `faceCount` slides have a face. */
  function chapterWithFaces(faceCount: number) {
    const items = photos(12);
    const slides = session(items).plan.chapters[0]?.carousel?.slides ?? [];
    const faced = slides.slice(0, faceCount).map((sl) => sl.itemId);
    const captions = debugCaptions(session(withFaces(items, faced)), peopleAssets());
    return { slideCount: slides.length, chapter: captions.find((c) => c.kind === 'chapter') };
  }

  // prd 3.22.8.2: faces ≥ 1 on ≥ 2 slides → people, «мы» allowed
  it('sets people and uses the «мы» template when two slides have a face', () => {
    const { slideCount, chapter } = chapterWithFaces(2);

    expect(slideCount).toBeGreaterThanOrEqual(2);
    expect(chapter).toMatchObject({ people: true, faceSlides: 2 });
    expect(chapter?.variants[0]).toMatchObject({ templateId: 'we', violations: [] });
  });

  // prd 3.22.8.2: one face slide is below the threshold → no people, fallback instead of «мы»
  it('does not set people when only one slide has a face', () => {
    const { chapter } = chapterWithFaces(1);

    expect(chapter).toMatchObject({ people: false, faceSlides: 1 });
    expect(chapter?.variants[0]?.templateId).toBeNull();
  });
});

describe('installDebugHook captions', () => {
  it('returns null from the caption hook when there is no session yet', async () => {
    const target: DebugTarget = {};

    installDebugHook(
      target,
      '?debug=1',
      () => null,
      () => Promise.resolve(assets()),
    );

    await expect(target.__tripPackCaptions?.()).resolves.toBeNull();
  });

  it('returns the caption dump of the current session with the loaded assets', async () => {
    const target: DebugTarget = {};
    const s = session(photos(12));
    const a = assets();

    installDebugHook(
      target,
      '?debug=1',
      () => s,
      () => Promise.resolve(a),
    );

    await expect(target.__tripPackCaptions?.()).resolves.toEqual(debugCaptions(s, a));
  });

  it('exposes no caption hook when debug mode is off', () => {
    const target: DebugTarget = {};

    installDebugHook(
      target,
      '',
      () => session(photos(4)),
      () => Promise.resolve(assets()),
    );

    expect('__tripPackCaptions' in target).toBe(false);
  });
});
