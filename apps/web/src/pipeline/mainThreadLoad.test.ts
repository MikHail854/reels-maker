import { describe, expect, it } from 'vitest';

import { type ObserverConstructor, startMainThreadLoad } from './mainThreadLoad';

type Entry = { duration: number };

/** A fake `PerformanceObserver` class; `emit` delivers entries to the last created observer. */
function fakeObserver(supportedEntryTypes: ReadonlyArray<string>, pending: Entry[] = []) {
  const state = {
    emit: (_entries: Entry[]) => {},
    observed: [] as string[],
    disconnects: 0,
  };
  class Fake {
    static readonly supportedEntryTypes = supportedEntryTypes;
    constructor(callback: (list: { getEntries(): ReadonlyArray<Entry> }) => void) {
      state.emit = (entries) => callback({ getEntries: () => entries });
    }
    observe(options: { type: string }) {
      state.observed.push(options.type);
    }
    disconnect() {
      state.disconnects += 1;
    }
    takeRecords() {
      return pending.splice(0);
    }
  }
  return { Observer: Fake as ObserverConstructor, state };
}

// prd 3.25.3
describe('startMainThreadLoad', () => {
  it('counts long tasks with their total and maximum when longtask is supported', () => {
    const { Observer, state } = fakeObserver(['longtask', 'mark']);
    const load = startMainThreadLoad(Observer);

    state.emit([{ duration: 60 }, { duration: 120 }]);
    state.emit([{ duration: 80 }]);
    const result = load.stop();

    expect(state.observed).toEqual(['longtask']);
    expect(result).toEqual({ supported: true, count: 3, totalMs: 260, maxMs: 120 });
  });

  it('includes queued entries when stopped before they are delivered', () => {
    const { Observer } = fakeObserver(['longtask'], [{ duration: 70 }]);
    const load = startMainThreadLoad(Observer);

    const result = load.stop();

    expect(result).toEqual({ supported: true, count: 1, totalMs: 70, maxMs: 70 });
  });

  it('disconnects once and keeps the totals when stopped twice', () => {
    const { Observer, state } = fakeObserver(['longtask']);
    const load = startMainThreadLoad(Observer);
    state.emit([{ duration: 55 }]);

    const first = load.stop();
    state.emit([{ duration: 500 }]);
    const second = load.stop();

    expect(state.disconnects).toBe(1);
    expect(second).toEqual(first);
  });

  it('reports not supported without observing when longtask is not a supported type', () => {
    const { Observer, state } = fakeObserver(['mark', 'measure']);

    const result = startMainThreadLoad(Observer).stop();

    expect(state.observed).toEqual([]);
    expect(result).toEqual({ supported: false, count: 0, totalMs: 0, maxMs: 0 });
  });

  it('reports not supported when there is no PerformanceObserver', () => {
    const result = startMainThreadLoad(undefined).stop();

    expect(result.supported).toBe(false);
  });
});
