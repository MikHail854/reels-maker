import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TripPlan } from '@trip-pack/core';

import type { TripProgress } from '../pipeline/runTrip';
import {
  createEtaTracker,
  DRAFT_STRIP_INTERVAL_MS,
  DRAFT_STRIP_MAX,
  draftCoverIds,
  estimateEta,
  ETA_MIN_ELAPSED_MS,
  overallPercent,
  PROGRESS_INTERVAL_MS,
  STAGE_WEIGHTS_PCT,
  stageRows,
  throttleLatest,
  throttleProgress,
} from './progress';

describe('stageRows', () => {
  it('marks ingest active and the rest waiting when no progress arrived yet', () => {
    const rows = stageRows(null);

    expect(rows.map((r) => r.status)).toEqual(['active', 'waiting', 'waiting', 'waiting']);
  });

  it('marks ingest done and hashing active with counts when hashing runs', () => {
    const rows = stageRows({ stage: 'ingest', phase: 'hash', done: 4, total: 9 });

    expect(rows.map((r) => r.status)).toEqual(['done', 'active', 'waiting', 'waiting']);
    expect(rows[1]).toMatchObject({ done: 4, total: 9, fromCache: null });
  });

  it('shows analysis counts and cache hits when the analysis runs', () => {
    const rows = stageRows({ stage: 'analysis', done: 10, total: 40, fromCache: 6 });

    expect(rows[2]).toMatchObject({ status: 'active', done: 10, total: 40, fromCache: 6 });
  });

  it('marks every earlier stage done when the plan is built', () => {
    const rows = stageRows({ stage: 'plan' });

    expect(rows.map((r) => r.status)).toEqual(['done', 'done', 'done', 'active']);
    expect(rows[3]).toMatchObject({ done: null, total: null });
  });
});

describe('throttleProgress', () => {
  const analysis = (done: number): TripProgress => ({
    stage: 'analysis',
    done,
    total: 100,
    fromCache: 0,
  });

  function setup() {
    vi.useFakeTimers();
    const applied: TripProgress[] = [];
    const throttle = throttleProgress(
      (p) => applied.push(p),
      PROGRESS_INTERVAL_MS,
      () => Date.now(),
    );
    return { applied, throttle };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it('applies the first report at once and coalesces reports within the interval', () => {
    const { applied, throttle } = setup();

    throttle.push(analysis(1));
    throttle.push(analysis(2));
    throttle.push(analysis(3));

    expect(applied).toEqual([analysis(1)]);
    vi.advanceTimersByTime(PROGRESS_INTERVAL_MS);
    expect(applied).toEqual([analysis(1), analysis(3)]);
  });

  it('applies a stage change at once when it arrives within the interval', () => {
    const { applied, throttle } = setup();
    throttle.push(analysis(99));
    throttle.push(analysis(100));

    throttle.push({ stage: 'plan' });

    expect(applied).toEqual([analysis(99), { stage: 'plan' }]);
    vi.advanceTimersByTime(PROGRESS_INTERVAL_MS);
    expect(applied).toHaveLength(2);
  });

  it('drops the pending report when cancelled', () => {
    const { applied, throttle } = setup();
    throttle.push(analysis(1));
    throttle.push(analysis(2));

    throttle.cancel();
    vi.advanceTimersByTime(PROGRESS_INTERVAL_MS);

    expect(applied).toEqual([analysis(1)]);
  });
});

describe('overallPercent', () => {
  it('is 0 when no progress arrived yet', () => {
    expect(overallPercent(null)).toBe(0);
  });

  it('adds the finished stages and the active stage share when the analysis runs', () => {
    const pct = overallPercent({ stage: 'analysis', done: 50, total: 100, fromCache: 0 });

    expect(pct).toBe(Math.floor(STAGE_WEIGHTS_PCT.ingest + STAGE_WEIGHTS_PCT.hash + 85 / 2));
  });

  it('counts every earlier stage when the plan is built', () => {
    expect(overallPercent({ stage: 'plan' })).toBe(100 - STAGE_WEIGHTS_PCT.plan);
  });

  it('ignores the counts of a stage that reports no items', () => {
    expect(overallPercent({ stage: 'ingest', phase: 'metadata', done: 0, total: 0 })).toBe(0);
  });

  it('sums the stage weights to 100', () => {
    expect(Object.values(STAGE_WEIGHTS_PCT).reduce((a, b) => a + b, 0)).toBe(100);
  });
});

// prd 3.22.5: ETA shown after ≥ 5 % and ≥ 10 s, from the average rate of the current stage.
describe('estimateEta', () => {
  it('is unknown when less than 5 % is done', () => {
    expect(estimateEta(4, 100, 60_000)).toEqual({ kind: 'unknown' });
  });

  it('is unknown when the stage ran less than 10 s', () => {
    expect(estimateEta(50, 100, ETA_MIN_ELAPSED_MS - 1)).toEqual({ kind: 'unknown' });
  });

  it('is unknown when nothing is done', () => {
    expect(estimateEta(0, 100, 60_000)).toEqual({ kind: 'unknown' });
  });

  it('extrapolates the average rate when both thresholds are reached', () => {
    // 5 of 100 in 10 s → 95 left at 0.5/s = 190 s ≈ 3 min.
    expect(estimateEta(5, 100, ETA_MIN_ELAPSED_MS)).toEqual({ kind: 'minutes', minutes: 3 });
  });

  it('answers «less than a minute» when under 60 s remain', () => {
    // 50 of 100 in 50 s → 50 s left.
    expect(estimateEta(50, 100, 50_000)).toEqual({ kind: 'lessThanMinute' });
  });

  it('rounds to at least one minute when exactly 60 s remain', () => {
    expect(estimateEta(50, 100, 60_000)).toEqual({ kind: 'minutes', minutes: 1 });
  });
});

describe('createEtaTracker', () => {
  const analysis = (done: number): TripProgress => ({
    stage: 'analysis',
    done,
    total: 100,
    fromCache: 0,
  });

  it('times the analysis from its first report when earlier stages took long', () => {
    const tracker = createEtaTracker();
    tracker.observe({ stage: 'ingest', phase: 'metadata', done: 10, total: 100 }, 0);

    tracker.observe(analysis(0), 100_000);
    const eta = tracker.observe(analysis(10), 120_000);

    // 10 of 100 in 20 s → 90 left at 0.5/s = 180 s.
    expect(eta).toEqual({ kind: 'minutes', minutes: 3 });
  });

  it('is unknown while the ingest runs because the analysis time is not known yet', () => {
    const tracker = createEtaTracker();
    tracker.observe({ stage: 'ingest', phase: 'hash', done: 0, total: 100 }, 0);

    const eta = tracker.observe({ stage: 'ingest', phase: 'hash', done: 50, total: 100 }, 30_000);

    expect(eta).toEqual({ kind: 'unknown' });
  });

  it('is unknown when the plan is built', () => {
    const tracker = createEtaTracker();
    tracker.observe(analysis(0), 0);

    expect(tracker.observe({ stage: 'plan' }, 60_000)).toEqual({ kind: 'unknown' });
  });
});

describe('throttleLatest', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup() {
    vi.useFakeTimers();
    const applied: number[] = [];
    const throttle = throttleLatest<number>(
      (v) => applied.push(v),
      DRAFT_STRIP_INTERVAL_MS,
      () => Date.now(),
    );
    return { applied, throttle };
  }

  // prd 3.22.5: the partial-results strip is updated at most every 2 s.
  it('defers a value pushed right after creation to the end of the interval', () => {
    const { applied, throttle } = setup();

    throttle.push(1);
    throttle.push(2);

    expect(applied).toEqual([]);
    vi.advanceTimersByTime(DRAFT_STRIP_INTERVAL_MS);
    expect(applied).toEqual([2]);
  });

  it('applies a value at once when the interval has passed', () => {
    const { applied, throttle } = setup();
    vi.advanceTimersByTime(DRAFT_STRIP_INTERVAL_MS);

    throttle.push(1);

    expect(applied).toEqual([1]);
  });

  it('drops the pending value when cancelled', () => {
    const { applied, throttle } = setup();
    throttle.push(1);

    throttle.cancel();
    vi.advanceTimersByTime(DRAFT_STRIP_INTERVAL_MS);

    expect(applied).toEqual([]);
  });
});

describe('draftCoverIds', () => {
  function planWith(covers: ReadonlyArray<string | null>): TripPlan {
    const chapters = covers.map((coverId) => ({
      carousel: coverId === null ? null : { coverId },
    }));
    return { chapters } as unknown as TripPlan;
  }

  it('lists the carousel covers in plan order and skips chapters without a carousel', () => {
    expect(draftCoverIds(planWith(['a', null, 'b']))).toEqual(['a', 'b']);
  });

  it('keeps at most 9 covers', () => {
    const covers = Array.from({ length: 12 }, (_, i) => `c${String(i)}`);

    expect(draftCoverIds(planWith(covers))).toHaveLength(DRAFT_STRIP_MAX);
  });
});
