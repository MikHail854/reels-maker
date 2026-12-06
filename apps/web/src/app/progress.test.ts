import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TripProgress } from '../pipeline/runTrip';
import { PROGRESS_INTERVAL_MS, stageRows, throttleProgress } from './progress';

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
