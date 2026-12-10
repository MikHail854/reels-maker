/**
 * Bounded undo/redo stacks of the review state (prd 3.24.1). Pure: every function returns a new
 * state and never mutates its input. The store (`store.ts`) decides what a step is and restores
 * snapshots; this module only keeps the stacks.
 *
 * Every entry carries a step `id` (assigned by the caller when the step is recorded, monotonically
 * increasing). An entry keeps its id while it moves between the undo and the redo stack, so
 * {@link topStepId} names the step `undo()` would revert — the strip toast (prd 3.24.1.7) compares
 * it with the id it saw right after its own edit.
 */

/** prd 3.24.1.3: undo depth; the oldest step is dropped beyond it. */
export const HISTORY_LIMIT = 50;

/** One recorded step: `snapshot` = the state on the other side of the step. */
export type HistoryEntry<T> = { readonly id: number; readonly snapshot: T };

/**
 * `past`: undo stack (last = most recent step; its snapshot = the state before that step).
 * `future`: redo stack (last = the next step to redo; its snapshot = the state after it).
 */
export type HistoryState<T> = {
  readonly past: ReadonlyArray<HistoryEntry<T>>;
  readonly future: ReadonlyArray<HistoryEntry<T>>;
};

/** Result of {@link undo} / {@link redo}: the new stacks and the snapshot to restore. */
export type HistoryMove<T> = { readonly state: HistoryState<T>; readonly restore: T };

/** Empty history (prd 3.24.1.2: new session, cancel, reset, date-range change). */
export function clear<T>(): HistoryState<T> {
  return { past: [], future: [] };
}

/**
 * Records a step whose previous state is `snapshot` (prd 3.24.1.1); the redo stack is cleared and
 * the oldest steps beyond `limit` are dropped (prd 3.24.1.3).
 */
export function push<T>(
  state: HistoryState<T>,
  snapshot: T,
  id: number,
  limit: number = HISTORY_LIMIT,
): HistoryState<T> {
  const past = [...state.past, { id, snapshot }];
  return { past: past.slice(Math.max(0, past.length - limit)), future: [] };
}

/**
 * Steps back (prd 3.24.1.4): `current` goes to the redo stack under the undone step's id; the
 * previous snapshot is returned for restoring. Null when there is nothing to undo.
 */
export function undo<T>(state: HistoryState<T>, current: T): HistoryMove<T> | null {
  const top = state.past.at(-1);
  if (top === undefined) return null;
  return {
    state: {
      past: state.past.slice(0, -1),
      future: [...state.future, { id: top.id, snapshot: current }],
    },
    restore: top.snapshot,
  };
}

/** Symmetric to {@link undo}: re-applies the last undone step. Null when there is none. */
export function redo<T>(state: HistoryState<T>, current: T): HistoryMove<T> | null {
  const top = state.future.at(-1);
  if (top === undefined) return null;
  return {
    state: {
      past: [...state.past, { id: top.id, snapshot: current }],
      future: state.future.slice(0, -1),
    },
    restore: top.snapshot,
  };
}

/** Id of the step `undo()` would revert; null when the undo stack is empty. */
export function topStepId<T>(state: HistoryState<T>): number | null {
  return state.past.at(-1)?.id ?? null;
}

/**
 * Structural equality of plain data (JSON-like values: primitives, arrays, plain objects); used
 * for the no-op check (prd 3.24.1.2). Object key order does not matter; a key holding
 * `undefined` equals a missing key.
 */
export function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((value, i) => sameData(value, b[i]));
  }
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(ra), ...Object.keys(rb)]);
  for (const key of keys) {
    if (!sameData(ra[key], rb[key])) return false;
  }
  return true;
}
