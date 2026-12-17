import type { AnalysisDecoder } from './analysisDecoder';

// Compare equal windows of real work. Skip model startup and let in-flight jobs drain
// after a switch. A lower queue time alone does not mean the trip finishes sooner.
const WINDOW = 20;
const MIN_GAIN = 0.1;
const MIN_WAIT_MS = 50;

export class AnalysisConcurrency {
  readonly stats: {
    initial: number;
    current: number;
    trials: number;
    normalMs: number;
    limitedMs: number;
    singleFiles: number;
    singleMs: number;
    parallelFiles: number;
    parallelMs: number;
  };
  private skip = 8;
  private start = 0;
  private count = 0;
  private waited = 0;
  private waits = 0;
  private trial = false;
  private baselineVideos = 0;
  private videos = 0;
  private changedWindows = 0;
  private lastCompletion: number | undefined;

  constructor(
    limit: number,
    private readonly queue: AnalysisDecoder['hevcQueue'],
  ) {
    this.stats = {
      initial: limit,
      current: limit,
      trials: 0,
      normalMs: 0,
      limitedMs: 0,
      singleFiles: 0,
      singleMs: 0,
      parallelFiles: 0,
      parallelMs: 0,
    };
  }

  finished(video: boolean, remaining: number, now = performance.now()): void {
    const { queue, stats } = this;
    if (!queue || stats.initial <= 1) return;
    // Attribute intervals between completions to the active limit. Exclude startup.
    if (this.lastCompletion !== undefined) {
      const ms = now - this.lastCompletion;
      if (stats.current === 1) {
        stats.singleFiles++;
        stats.singleMs += ms;
      } else {
        stats.parallelFiles++;
        stats.parallelMs += ms;
      }
    }
    this.lastCompletion = now;
    if (this.skip > 0) {
      if (--this.skip === 0) this.reset(now);
      return;
    }
    if (video) this.videos++;
    if (++this.count < WINDOW) return;
    const elapsed = now - this.start;
    if (this.trial) {
      stats.limitedMs = elapsed / WINDOW;
      const comparable = Math.abs(this.baselineVideos - this.videos) <= WINDOW / 4;
      const faster = comparable && stats.limitedMs < stats.normalMs * (1 - MIN_GAIN);
      if (!faster) stats.current = stats.initial;
      this.trial = false;
      this.changedWindows = 0;
      this.skip = faster ? 0 : 40;
    } else if (stats.current === 1) {
      // Avoid forcing a slower two-decoder window every 80 files. Require
      // sustained evidence of a slowdown or a different mix before retesting.
      const changed = Math.abs(this.baselineVideos - this.videos) > WINDOW / 4;
      const slower = elapsed / WINDOW > stats.limitedMs * 1.25;
      this.changedWindows = changed || slower ? this.changedWindows + 1 : 0;
      if (this.changedWindows >= 2 && remaining >= WINDOW * 2 + stats.initial * 2) {
        stats.current = stats.initial;
        this.skip = 4;
      }
    } else if (
      remaining >= WINDOW * 2 &&
      queue.waits - this.waits >= WINDOW / 4 &&
      queue.totalMs - this.waited >= WINDOW * MIN_WAIT_MS
    ) {
      stats.normalMs = elapsed / WINDOW;
      stats.limitedMs = 0;
      stats.trials++;
      this.baselineVideos = this.videos;
      this.trial = true;
      stats.current = 1;
      this.skip = 4;
    }
    this.reset(now);
  }

  private reset(now: number): void {
    this.start = now;
    this.count = 0;
    this.videos = 0;
    this.waited = this.queue?.totalMs ?? 0;
    this.waits = this.queue?.waits ?? 0;
  }
}
