import {
  ANALYSIS_VERSION,
  AppError,
  EMPTY_PLAN_OVERRIDES,
  HIST_BINS,
  type MediaItem,
  parseTripSettings,
  type PlanOverrides,
} from '@trip-pack/core';
import type { IngestResult } from '@trip-pack/media-web';
import { describe, expect, it } from 'vitest';

import { planOf, type TripSession } from '../pipeline/session';
import { setCover } from '../review/edits';
import { debugReport, type DebugTarget, installDebugHook, isDebugMode } from './debugMode';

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
