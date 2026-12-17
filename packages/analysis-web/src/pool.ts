/**
 * Generic Comlink worker pool (prd 3.13), shared by the metrics, embedding and face workers.
 *
 * - Size: `min(4, hardwareConcurrency − 1)`, at least 1; 1 on iOS (prd 3.13) — see {@link poolSize}.
 * - One task per worker at a time (photos are processed one at a time per worker, prd 3.13);
 *   extra tasks wait in a FIFO queue. Workers start lazily on their first task and are reused.
 * - Abort of a queued task removes it; abort of a running task terminates its worker (prd 3.13:
 *   on cancel terminate workers) and the slot gets a fresh worker on the next task. Both reject with
 *   `E_CANCELLED`. {@link WorkerPool.dispose} cancels everything and terminates all workers.
 * - A worker crash (`error` / `messageerror` event) terminates that worker and rejects its task with
 *   `crashError` (default `E_INTERNAL`). A task rejection that carries a serialized AppError (see
 *   {@link rethrowForTransfer}) is rebuilt; any other rejection becomes `E_INTERNAL`.
 * - Circuit breaker (T12 review): {@link MAX_CONSECUTIVE_FRESH_CRASHES} crashes in a row of fresh
 *   workers (workers that never completed a task) with no success in between mean the workers
 *   cannot run at all (script/wasm fails to load, OOM at start). The pool then fails: queued and
 *   later tasks reject with `E_INTERNAL` (`details.reason = 'pool_failed'`), see {@link WorkerPool.failed}.
 */
import {
  AppError,
  deserializeAppError,
  isAppError,
  serializeAppError,
  toAppError,
} from '@trip-pack/core';
import * as Comlink from 'comlink';

/** Hard cap of pool workers (prd 3.13). */
export const MAX_POOL_WORKERS = 4; // prd 3.13
/** Pool size on iOS, where a tab is killed at ~1–2 GB (prd 3.13). */
export const IOS_POOL_WORKERS = 1; // prd 3.13
/** Consecutive crashes of fresh workers (no success in between) that fail the pool (T12 review). */
export const MAX_CONSECUTIVE_FRESH_CRASHES = 3;

/** Inputs of {@link poolSize}; injectable for tests. */
export type PoolSizeEnv = {
  /** `navigator.hardwareConcurrency`; missing/invalid → 1 worker. */
  readonly hardwareConcurrency?: number | undefined;
  readonly isIOS?: boolean | undefined;
};

/** Worker count per prd 3.13: iOS → 1, else `min(4, hardwareConcurrency − 1)`, at least 1. */
export function poolSize(env: PoolSizeEnv): number {
  if (env.isIOS === true) return IOS_POOL_WORKERS;
  const hc = env.hardwareConcurrency;
  if (hc === undefined || !Number.isFinite(hc)) return 1;
  return Math.max(1, Math.min(MAX_POOL_WORKERS, Math.floor(hc) - 1));
}

/** Minimal navigator shape read by {@link detectPoolEnv}. */
export type NavigatorLike = {
  readonly hardwareConcurrency?: number;
  readonly platform?: string;
  readonly maxTouchPoints?: number;
};

/**
 * Reads {@link PoolSizeEnv} from `navigator`. iOS has no feature probe for its per-tab memory limit,
 * so this is the one platform check: `platform` iPhone/iPad/iPod, or `MacIntel` with touch
 * (iPadOS reports a desktop platform).
 */
export function detectPoolEnv(nav: NavigatorLike | undefined = globalThis.navigator): PoolSizeEnv {
  if (nav === undefined) return {};
  const platform = nav.platform ?? '';
  const isIOS =
    /^(iPhone|iPad|iPod)/.test(platform) ||
    (platform === 'MacIntel' && (nav.maxTouchPoints ?? 0) > 1);
  return { hardwareConcurrency: nav.hardwareConcurrency, isIOS };
}

/** Options of {@link WorkerPool}. */
export type WorkerPoolOptions = {
  /** Creates one worker that runs `Comlink.expose(api)`. */
  readonly createWorker: () => Worker;
  /** Explicit worker count (clamped to 1..{@link MAX_POOL_WORKERS}); default {@link poolSize}(`env`). */
  readonly size?: number | undefined;
  /** Sizing inputs; default {@link detectPoolEnv}(). */
  readonly env?: PoolSizeEnv | undefined;
  /** Error for a task whose worker crashed; default `E_INTERNAL`. */
  readonly crashError?: (() => AppError) | undefined;
  /** Name used in diagnostic messages. */
  readonly name?: string | undefined;
  /** Circuit breaker threshold; default {@link MAX_CONSECUTIVE_FRESH_CRASHES}. */
  readonly maxFreshCrashes?: number | undefined;
  /** For costly model workers, grow only after this many consecutive backlogged completions. */
  readonly growAfter?: number;
};

/** Options of {@link WorkerPool.run}. */
export type RunOptions<T> = {
  readonly signal?: AbortSignal | undefined;
  /** Releases a result that arrives after the task was cancelled (e.g. closes a bitmap). */
  readonly disposeLate?: ((value: T) => void) | undefined;
};

/** A unit of work: calls the worker's API and resolves with its result. */
export type PoolTask<Api, T> = (api: Comlink.Remote<Api>) => Promise<T>;

type Job = {
  readonly enqueuedAt: number;
  startedAt?: number;
  readonly task: (api: Comlink.Remote<unknown>) => Promise<unknown>;
  readonly signal: AbortSignal | undefined;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: AppError) => void;
  readonly disposeLate: ((value: unknown) => void) | undefined;
  onAbort?: () => void;
};

type Slot = {
  worker: Worker | null;
  remote: Comlink.Remote<unknown> | null;
  job: Job | null;
  /** The current worker completed at least one task. */
  proven: boolean;
};

/**
 * Converts any error into a structured-clone-safe serialized AppError. Worker APIs throw the result
 * so the pool can rebuild the AppError (Comlink keeps only name/message of thrown `Error`s).
 */
export function rethrowForTransfer(error: unknown): never {
  // A plain object on purpose: Comlink would strip `code`/`details` from an Error instance.
  // eslint-disable-next-line @typescript-eslint/only-throw-error
  throw serializeAppError(toAppError(error, 'Worker task failed'));
}

/** Maps a task rejection (serialized AppError, AppError, anything else) to an AppError. */
function taskError(error: unknown): AppError {
  if (isAppError(error)) return error;
  return deserializeAppError(error); // non-AppError payloads become E_INTERNAL
}

/** Lazily started pool of Comlink workers exposing `Api`. */
export class WorkerPool<Api> {
  readonly activity = { jobs: 0, waitMs: 0, busyMs: 0, peakWorkers: 0 };
  private readonly slots: Slot[];
  private readonly queue: Job[] = [];
  private readonly createWorker: () => Worker;
  private readonly crashError: () => AppError;
  private readonly name: string;
  private readonly maxFreshCrashes: number;
  private freshCrashes = 0;
  private failure: AppError | null = null;
  private disposed = false;
  private readonly growAfter: number;
  private parallelism: number;
  private backlog = 0;

  constructor(options: WorkerPoolOptions) {
    const n =
      options.size === undefined
        ? poolSize(options.env ?? detectPoolEnv())
        : Math.max(1, Math.min(MAX_POOL_WORKERS, Math.floor(options.size)));
    this.growAfter = options.growAfter ?? 0;
    this.parallelism = this.growAfter > 0 ? 1 : n;
    this.slots = Array.from({ length: n }, () => ({
      worker: null,
      remote: null,
      job: null,
      proven: false,
    }));
    this.createWorker = options.createWorker;
    this.name = options.name ?? 'worker';
    this.crashError =
      options.crashError ?? (() => new AppError('E_INTERNAL', `${this.name} crashed`));
    this.maxFreshCrashes = Math.max(
      1,
      Math.floor(options.maxFreshCrashes ?? MAX_CONSECUTIVE_FRESH_CRASHES),
    );
  }

  /**
   * The pool failure once the circuit breaker opened (`E_INTERNAL`, `details.reason =
   * 'pool_failed'`); null while the pool works. Every later {@link run} rejects with it.
   */
  get failed(): AppError | null {
    return this.failure;
  }

  /** Max concurrent workers. */
  get size(): number {
    return this.slots.length;
  }

  /** Live workers (for tests/diagnostics). */
  get workerCount(): number {
    return this.slots.filter((s) => s.worker !== null).length;
  }

  /** Tasks waiting for a free worker (for tests/diagnostics). */
  get queued(): number {
    return this.queue.length;
  }

  /**
   * Runs `task` on the next free worker.
   *
   * @throws AppError `E_CANCELLED` (abort or dispose), the task's own AppError, `crashError` when
   *   the worker crashes, `E_INTERNAL` for any other failure (including a worker that cannot start)
   */
  run<T>(task: PoolTask<Api, T>, options: RunOptions<T> = {}): Promise<T> {
    const { signal } = options;
    if (this.disposed) return Promise.reject(this.cancelled('pool disposed'));
    if (this.failure !== null) return Promise.reject(this.failure);
    if (signal?.aborted === true) return Promise.reject(this.cancelled('task cancelled'));
    return new Promise<T>((resolve, reject) => {
      const job: Job = {
        enqueuedAt: performance.now(),
        task: task as unknown as Job['task'],
        signal,
        resolve: resolve as (value: unknown) => void,
        reject,
        disposeLate: options.disposeLate as Job['disposeLate'],
      };
      job.onAbort = () => this.abort(job);
      signal?.addEventListener('abort', job.onAbort, { once: true });
      this.queue.push(job);
      this.dispatch();
    });
  }

  /** Rejects every pending task with `E_CANCELLED` and terminates all workers. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const job of this.queue.splice(0)) this.settle(job, this.cancelled('pool disposed'));
    for (const slot of this.slots) {
      const running = slot.job;
      this.kill(slot);
      if (running) this.settle(running, this.cancelled('pool disposed'));
    }
  }

  private cancelled(what: string): AppError {
    return new AppError('E_CANCELLED', `${this.name}: ${what}`);
  }

  private settle(job: Job, result: { value: unknown } | AppError): void {
    if (job.onAbort) job.signal?.removeEventListener('abort', job.onAbort);
    if (result instanceof AppError) job.reject(result);
    else job.resolve(result.value);
  }

  private abort(job: Job): void {
    const queued = this.queue.indexOf(job);
    if (queued >= 0) {
      this.queue.splice(queued, 1);
      this.settle(job, this.cancelled('task cancelled'));
      return;
    }
    const slot = this.slots.find((s) => s.job === job);
    if (!slot) return;
    this.kill(slot); // prd 3.13: on cancel terminate workers
    this.settle(job, this.cancelled('task cancelled'));
    this.dispatch();
  }

  private kill(slot: Slot): void {
    // The Comlink call in flight on this worker never settles after terminate(); its promise is
    // unreachable once the slot drops the worker and is garbage-collected with it.
    slot.job = null;
    slot.remote = null;
    slot.proven = false;
    slot.worker?.terminate();
    slot.worker = null;
  }

  private crash(slot: Slot, worker: Worker): void {
    if (slot.worker !== worker) return;
    const running = slot.job;
    const fresh = !slot.proven;
    this.kill(slot);
    if (running) this.settle(running, this.crashError());
    if (fresh) this.freshCrashes += 1;
    if (this.freshCrashes >= this.maxFreshCrashes) this.fail();
    else this.dispatch();
  }

  /** Opens the circuit breaker: queued tasks reject, workers are terminated. */
  private fail(): void {
    const failure = new AppError(
      'E_INTERNAL',
      `${this.name}: ${String(this.freshCrashes)} fresh workers crashed in a row`,
      { details: { reason: 'pool_failed', pool: this.name } },
    );
    this.failure = failure;
    for (const job of this.queue.splice(0)) this.settle(job, failure);
    for (const slot of this.slots) {
      const running = slot.job;
      this.kill(slot);
      if (running) this.settle(running, failure);
    }
  }

  private spawn(slot: Slot): Comlink.Remote<unknown> {
    const worker = this.createWorker();
    worker.addEventListener('error', (event: Event) => {
      event.preventDefault();
      this.crash(slot, worker);
    });
    worker.addEventListener('messageerror', () => this.crash(slot, worker));
    const remote = Comlink.wrap<unknown>(worker);
    slot.worker = worker;
    slot.remote = remote;
    return remote;
  }

  /** Start module loading during model initialization. No tasks are submitted. */
  warmup(limit: number): void {
    if (this.disposed || this.failure) return;
    for (const slot of this.slots.slice(0, Math.min(limit, this.parallelism))) {
      if (slot.worker) continue;
      try {
        this.spawn(slot);
      } catch {
        // Retry via the ordinary task path, which handles startup errors.
        break;
      }
    }
  }

  private dispatch(): void {
    for (let i = 0; i < this.parallelism; i++) {
      const slot = this.slots[i]!;
      if (this.disposed || slot.job !== null) continue;
      const job = this.queue.shift();
      if (job) this.start(slot, job);
    }
  }

  private start(slot: Slot, job: Job): void {
    let remote: Comlink.Remote<unknown>;
    try {
      remote = slot.remote ?? this.spawn(slot);
    } catch (cause) {
      this.kill(slot);
      this.settle(job, new AppError('E_INTERNAL', `${this.name} could not start`, { cause }));
      this.dispatch();
      return;
    }
    slot.job = job;
    job.startedAt = performance.now();
    this.activity.jobs++;
    this.activity.waitMs += job.startedAt - job.enqueuedAt;
    this.activity.peakWorkers = Math.max(
      this.activity.peakWorkers,
      this.slots.filter((s) => s.job !== null).length,
    );
    // A task that throws synchronously becomes a rejection too.
    const work = Promise.resolve().then(() => job.task(remote));
    work.then(
      (value) => this.finish(slot, job, { value }),
      (error: unknown) => this.finish(slot, job, taskError(error)),
    );
  }

  private finish(slot: Slot, job: Job, result: { value: unknown } | AppError): void {
    if (slot.job !== job) {
      // Cancelled or crashed meanwhile: the job is already settled.
      if (!(result instanceof AppError)) job.disposeLate?.(result.value);
      return;
    }
    slot.job = null;
    // The worker answered (a result or its own error): it runs, so the breaker resets.
    slot.proven = true;
    this.freshCrashes = 0;
    this.activity.busyMs += performance.now() - (job.startedAt ?? performance.now());
    this.settle(job, result);
    if (this.parallelism < this.size) {
      this.backlog = this.queue.length > 0 ? this.backlog + 1 : 0;
      if (this.backlog >= this.growAfter) {
        this.parallelism++;
        this.backlog = 0;
      }
    }
    this.dispatch();
  }
}
