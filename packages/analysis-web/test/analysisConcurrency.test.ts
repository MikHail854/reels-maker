import { describe, expect, it } from 'vitest';
import { AnalysisConcurrency } from '../src/analysisConcurrency';

function scenario() {
  const queue = { waits: 0, totalMs: 0, maxMs: 0, maxHeldMs: 0 };
  const controller = new AnalysisConcurrency(2, queue);
  let now = 0;
  function complete(count: number, ms: number, wait = 0, video = false, remaining = 300) {
    for (let i = 0; i < count; i++) {
      now += ms;
      if (wait) queue.waits++;
      queue.totalMs += wait;
      controller.finished(video, remaining, now);
    }
  }
  return { complete, stats: controller.stats };
}

describe('HEVC concurrency', () => {
  it('ignores startup and avoids trials with little queuing or too few remaining files', () => {
    const { complete, stats } = scenario();
    complete(8, 200, 200);
    complete(20, 100, 10);
    complete(20, 150, 100, false, 25);
    expect(stats.trials).toBe(0);
    expect(stats.current).toBe(2);
  });
  it('keeps the faster single decoder until a sustained slowdown', () => {
    const { complete, stats } = scenario();
    complete(28, 160, 100);
    expect(stats.current).toBe(1);
    complete(24, 100);
    expect(stats).toMatchObject({ current: 1, trials: 1, normalMs: 160, limitedMs: 100 });
    complete(240, 100);
    expect(stats).toMatchObject({
      current: 1,
      trials: 1,
      singleFiles: 264,
      singleMs: 26400,
      parallelFiles: 27,
      parallelMs: 4320,
    });
    complete(20, 170);
    complete(20, 100);
    complete(20, 170);
    expect(stats.current).toBe(1);
    complete(20, 170);
    expect(stats.current).toBe(2);
  });
  it('rechecks when the mix changes for two consecutive windows', () => {
    const { complete, stats } = scenario();
    complete(28, 160, 100);
    complete(24, 100);
    complete(40, 100, 0, true);
    expect(stats.current).toBe(2);
  });
  it.each([
    [155, false],
    [180, false],
    [90, true],
  ] as const)('reverts for inconclusive timing %i or different video mix %s', (time, video) => {
    const { complete, stats } = scenario();
    complete(28, 160, 100);
    complete(24, time, 0, video);
    expect(stats.current).toBe(2);
  });
});
