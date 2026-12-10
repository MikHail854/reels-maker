import { describe, expect, it } from 'vitest';

import {
  clear,
  HISTORY_LIMIT,
  type HistoryState,
  push,
  redo,
  sameData,
  topStepId,
  undo,
} from './history';

function pushAll(snapshots: ReadonlyArray<string>, limit = HISTORY_LIMIT): HistoryState<string> {
  return snapshots.reduce<HistoryState<string>>(
    (state, snapshot, i) => push(state, snapshot, i + 1, limit),
    clear(),
  );
}

describe('push', () => {
  it('records the previous snapshot as the latest undo step when a step is pushed', () => {
    const state = push(clear<string>(), 'a', 1);

    expect(state.past).toEqual([{ id: 1, snapshot: 'a' }]);
    expect(state.future).toEqual([]);
  });

  it('drops the oldest steps when more than the limit are pushed', () => {
    // prd 3.24.1.3: HISTORY_LIMIT = 50
    const snapshots = Array.from({ length: HISTORY_LIMIT + 2 }, (_, i) => `s${String(i)}`);

    const state = pushAll(snapshots);

    expect(HISTORY_LIMIT).toBe(50);
    expect(state.past).toHaveLength(50);
    expect(state.past[0]?.snapshot).toBe('s2');
    expect(state.past.at(-1)?.snapshot).toBe('s51');
  });

  it('clears the redo stack when a new step is pushed after an undo', () => {
    // prd 3.24.1.3
    const undone = undo(pushAll(['a', 'b']), 'c');
    expect(undone?.state.future).toHaveLength(1);

    const state = push(undone?.state ?? clear(), 'b2', 3);

    expect(state.future).toEqual([]);
    expect(state.past.map((e) => e.snapshot)).toEqual(['a', 'b2']);
  });

  it('does not change the input state when a step is pushed', () => {
    const before = pushAll(['a']);

    push(before, 'b', 2);

    expect(before.past).toHaveLength(1);
  });
});

describe('undo', () => {
  it('returns the previous snapshot and moves the current one to redo when there is a step', () => {
    // prd 3.24.1.4
    const move = undo(pushAll(['a', 'b']), 'c');

    expect(move?.restore).toBe('b');
    expect(move?.state.past.map((e) => e.snapshot)).toEqual(['a']);
    expect(move?.state.future).toEqual([{ id: 2, snapshot: 'c' }]);
  });

  it('returns null when there is nothing to undo', () => {
    expect(undo(clear<string>(), 'x')).toBeNull();
  });
});

describe('redo', () => {
  it('restores the undone snapshot and moves the current one back to undo when redone', () => {
    // prd 3.24.1.4: redo is symmetric
    const undone = undo(pushAll(['a', 'b']), 'c');

    const move = redo(undone?.state ?? clear(), 'b');

    expect(move?.restore).toBe('c');
    expect(move?.state.past).toEqual([
      { id: 1, snapshot: 'a' },
      { id: 2, snapshot: 'b' },
    ]);
    expect(move?.state.future).toEqual([]);
  });

  it('returns null when there is nothing to redo', () => {
    expect(redo(pushAll(['a']), 'b')).toBeNull();
  });
});

describe('topStepId', () => {
  it('names the step undo would revert, following undo and redo', () => {
    // prd 3.24.1.7: the strip toast undoes only when its removal is still the latest step
    const state = pushAll(['a', 'b']);
    const undone = undo(state, 'c');
    const redone = redo(undone?.state ?? clear(), 'b');

    expect(topStepId(state)).toBe(2);
    expect(topStepId(undone?.state ?? clear())).toBe(1);
    expect(topStepId(redone?.state ?? clear())).toBe(2);
    expect(topStepId(clear())).toBeNull();
  });
});

describe('sameData', () => {
  it('treats structurally equal objects as the same regardless of key order', () => {
    expect(sameData({ a: [1, { b: 'x' }], c: null }, { c: null, a: [1, { b: 'x' }] })).toBe(true);
  });

  it('treats an undefined key as missing', () => {
    expect(sameData({ a: 1, t: undefined }, { a: 1 })).toBe(true);
  });

  it('detects differing values, lengths and kinds', () => {
    expect(sameData({ a: [1, 2] }, { a: [1] })).toBe(false);
    expect(sameData({ a: 1 }, { a: '1' })).toBe(false);
    expect(sameData([1], { 0: 1 })).toBe(false);
    expect(sameData(null, {})).toBe(false);
  });
});
