/** Main-thread long tasks observed during the analysis stage (prd 3.25.3). */
export type MainThreadLoad = {
  /** False where the browser has no `longtask` entries; the counters are then zero. */
  readonly supported: boolean;
  readonly count: number;
  readonly totalMs: number;
  readonly maxMs: number;
};

type LongTaskEntry = Pick<PerformanceEntry, 'duration'>;
type LongTaskList = { getEntries(): ReadonlyArray<LongTaskEntry> };
type LongTaskObserver = {
  observe(options: { type: string }): void;
  disconnect(): void;
  takeRecords?(): ReadonlyArray<LongTaskEntry>;
};

/** The subset of `PerformanceObserver` the counter uses; injectable for unit tests. */
export type ObserverConstructor = {
  new (callback: (list: LongTaskList) => void): LongTaskObserver;
  readonly supportedEntryTypes?: ReadonlyArray<string>;
};

function defaultObserver(): ObserverConstructor | undefined {
  return typeof PerformanceObserver === 'undefined' ? undefined : PerformanceObserver;
}

/**
 * Starts counting main-thread long tasks (prd 3.25.3). `stop()` disconnects the observer and
 * returns the totals; it is idempotent, so callers can stop in a `finally`.
 */
export function startMainThreadLoad(
  Observer: ObserverConstructor | undefined = defaultObserver(),
): {
  stop(): MainThreadLoad;
} {
  let count = 0;
  let totalMs = 0;
  let maxMs = 0;
  const supported = Observer?.supportedEntryTypes?.includes('longtask') === true;
  const add = (entries: ReadonlyArray<LongTaskEntry>) => {
    for (const entry of entries) {
      count += 1;
      totalMs += entry.duration;
      maxMs = Math.max(maxMs, entry.duration);
    }
  };
  let observer: LongTaskObserver | undefined;
  if (Observer && supported) {
    observer = new Observer((list) => add(list.getEntries()));
    observer.observe({ type: 'longtask' });
  }
  let result: MainThreadLoad | undefined;
  return {
    stop() {
      if (result) return result;
      // Entries queued but not yet delivered to the callback still belong to this stage.
      if (observer?.takeRecords) add(observer.takeRecords());
      observer?.disconnect();
      observer = undefined;
      // Frozen: a late callback after stop() does not change the reported totals.
      result = { supported, count, totalMs, maxMs };
      return result;
    },
  };
}
