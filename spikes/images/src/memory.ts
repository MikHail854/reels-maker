/**
 * Memory sampling. Two sources, both Chromium-only:
 * - `performance.memory.usedJSHeapSize` (main-thread JS heap; excludes workers and decoded images)
 * - `performance.measureUserAgentSpecificMemory()` (whole page incl. workers; needs crossOriginIsolated;
 *   resolves lazily, so we run it in a background loop and attribute samples to the current phase).
 * Neither sees GPU/decoder memory: for the real peak use the browser task manager (see docs).
 */
import { round } from './stats';
import type { MemorySample } from './types';

type UaMemory = { bytes: number };
type PerfExt = Performance & {
  memory?: { usedJSHeapSize: number };
  measureUserAgentSpecificMemory?: () => Promise<UaMemory>;
};

const perf = performance as PerfExt;

export class MemoryMonitor {
  private phase = 'idle';
  private readonly heapPeak = new Map<string, number>();
  private readonly uaPeak = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private uaLoop = false;
  /** Why measureUserAgentSpecificMemory produced nothing (null = no error; may still be pending). */
  uaError: string | null = null;

  start(): void {
    this.timer = setInterval(() => this.sampleHeap(), 200);
    if (window.crossOriginIsolated && typeof perf.measureUserAgentSpecificMemory === 'function') {
      this.uaLoop = true;
      void this.loopUa();
    }
  }

  setPhase(phase: string): void {
    this.sampleHeap();
    this.phase = phase;
  }

  private sampleHeap(): void {
    const used = perf.memory?.usedJSHeapSize;
    if (used === undefined) return;
    this.heapPeak.set(this.phase, Math.max(this.heapPeak.get(this.phase) ?? 0, used));
  }

  private async loopUa(): Promise<void> {
    while (this.uaLoop && perf.measureUserAgentSpecificMemory) {
      const phase = this.phase;
      try {
        const r = await perf.measureUserAgentSpecificMemory();
        this.uaPeak.set(phase, Math.max(this.uaPeak.get(phase) ?? 0, r.bytes));
      } catch (e) {
        this.uaError = e instanceof DOMException ? e.name : String(e);
        return;
      }
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.uaLoop = false;
  }

  samples(): MemorySample[] {
    const phases = new Set([...this.heapPeak.keys(), ...this.uaPeak.keys()]);
    const mb = (v: number | undefined): number | null =>
      v === undefined ? null : round(v / 1048576);
    return [...phases].map((phase) => ({
      phase,
      mainHeapPeakMB: mb(this.heapPeak.get(phase)),
      uaMemoryMB: mb(this.uaPeak.get(phase)),
      note: [
        perf.memory ? '' : 'performance.memory n/a',
        this.uaError ? `UA memory error: ${this.uaError}` : '',
      ]
        .filter(Boolean)
        .join('; '),
    }));
  }

  overallPeakMB(): { mainHeap: number | null; ua: number | null; uaNote: string } {
    const max = (m: Map<string, number>): number | null =>
      m.size ? round(Math.max(...m.values()) / 1048576) : null;
    const uaNote =
      this.uaError ??
      (this.uaPeak.size ? 'ok' : 'no sample resolved during the run (resolves lazily, ~20 s)');
    return { mainHeap: max(this.heapPeak), ua: max(this.uaPeak), uaNote };
  }
}
