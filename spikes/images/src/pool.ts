/** Comlink worker pool: one task per worker at a time (one decoded image per worker, prd 3.13). */
import { type Remote, releaseProxy, wrap } from 'comlink';
import type { BenchApi } from './bench.worker';

/** prd 3.13: workers = min(4, hardwareConcurrency − 1), at least 1. */
export function defaultWorkerCount(): number {
  return Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
}

/**
 * Watchdog per task. Comlink never rejects when a worker dies (e.g. OOM kill without an `error`
 * event), so a call that takes longer than this is treated as a crash and the worker is replaced.
 */
const TASK_TIMEOUT_MS = 180_000;

/** Raised when a worker crashed, failed to deserialize a message or timed out. */
export class WorkerCrash extends Error {
  constructor(readonly reason: 'error' | 'messageerror' | 'timeout') {
    super(`worker ${reason}`);
    this.name = 'WorkerCrash';
  }
}

type Slot = { worker: Worker; api: Remote<BenchApi>; dead: Promise<never> };

function spawn(index: number): Slot {
  const worker = new Worker(new URL('./bench.worker.ts', import.meta.url), {
    type: 'module',
    name: `bench-${index}`,
  });
  const dead = new Promise<never>((_, reject) => {
    worker.addEventListener('error', () => reject(new WorkerCrash('error')), { once: true });
    worker.addEventListener('messageerror', () => reject(new WorkerCrash('messageerror')), {
      once: true,
    });
  });
  dead.catch(() => undefined); // observed via race(); avoid unhandled rejection noise
  return { worker, api: wrap<BenchApi>(worker), dead };
}

function kill(slot: Slot): void {
  slot.api[releaseProxy]();
  slot.worker.terminate();
}

async function withWatchdog<R>(slot: Slot, call: Promise<R>): Promise<R> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new WorkerCrash('timeout')), TASK_TIMEOUT_MS);
  });
  try {
    return await Promise.race([call, slot.dead, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export class WorkerPool {
  private readonly slots: Slot[] = [];
  private spawned = 0;
  /** Number of workers replaced after a crash during this pool's lifetime. */
  crashes = 0;

  constructor(readonly size: number) {
    for (let i = 0; i < size; i++) this.slots.push(spawn(this.spawned++));
  }

  /** Current worker APIs (a crashed worker is replaced, so do not cache these across tasks). */
  get apis(): ReadonlyArray<Remote<BenchApi>> {
    return this.slots.map((s) => s.api);
  }

  /**
   * Runs `task` over `items` with at most `size` in flight; results keep the input order.
   * If a worker crashes, it is replaced and the item gets `onCrash(item, err)`; without
   * `onCrash` the crash is rethrown.
   */
  async map<T, R>(
    items: ReadonlyArray<T>,
    task: (api: Remote<BenchApi>, item: T) => Promise<R>,
    onProgress?: (done: number, total: number) => void,
    onCrash?: (item: T, err: WorkerCrash) => R,
  ): Promise<R[]> {
    const out = new Array<R>(items.length);
    let next = 0;
    let done = 0;
    const runner = async (slotIndex: number): Promise<void> => {
      while (next < items.length) {
        const i = next++;
        const item = items[i] as T;
        const slot = this.slots[slotIndex] as Slot;
        try {
          out[i] = await withWatchdog(slot, task(slot.api, item));
        } catch (e) {
          if (!(e instanceof WorkerCrash)) throw e;
          kill(slot);
          this.slots[slotIndex] = spawn(this.spawned++);
          this.crashes++;
          if (!onCrash) throw e;
          out[i] = onCrash(item, e);
        }
        onProgress?.(++done, items.length);
      }
    };
    await Promise.all(this.slots.map((_, idx) => runner(idx)));
    return out;
  }

  terminate(): void {
    for (const slot of this.slots) kill(slot);
  }
}
