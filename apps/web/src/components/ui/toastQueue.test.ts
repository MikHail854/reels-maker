import { describe, expect, it } from 'vitest';

import { dropToast, pushToast, shiftToast, type ToastEntry } from './toastQueue';

describe('pushToast', () => {
  it('queues a message behind the shown one when the texts differ', () => {
    // T66: «Скопировано» and a save notice share one toast; neither is dropped
    const queue: ToastEntry[] = [{ id: 1, text: 'Сохранено в «01 Рим»' }];

    const next = pushToast(queue, 'Скопировано', 2);

    expect(next).toEqual([
      { id: 1, text: 'Сохранено в «01 Рим»' },
      { id: 2, text: 'Скопировано' },
    ]);
  });

  it('renews the last entry instead of queueing a duplicate when the text repeats', () => {
    // T66: a repeated copy restarts the shown toast's timer (new id) and shows it once
    const queue: ToastEntry[] = [{ id: 1, text: 'Скопировано' }];

    const next = pushToast(queue, 'Скопировано', 2);

    expect(next).toEqual([{ id: 2, text: 'Скопировано' }]);
  });

  it('adds the first message to an empty queue', () => {
    expect(pushToast([], 'Скопировано', 1)).toEqual([{ id: 1, text: 'Скопировано' }]);
  });
});

describe('pushToast with a tag', () => {
  const undo = { label: 'Вернуть', onClick: () => undefined };

  // prd 3.22.13.3: a newer removal replaces the toast (only the last removal is undoable)
  it('replaces the queued entry with the same tag in place when a tagged entry is pushed', () => {
    const queue: ToastEntry[] = [
      { id: 1, text: 'Кадр убран', tag: 'remove', action: undo, durationMs: 5000 },
      { id: 2, text: 'Скопировано' },
    ];

    const next = pushToast(queue, 'Кадр убран', 3, {
      tag: 'remove',
      action: undo,
      durationMs: 5000,
    });

    expect(next.map((e) => e.id)).toEqual([3, 2]);
    expect(next[0]).toEqual({
      id: 3,
      text: 'Кадр убран',
      tag: 'remove',
      action: undo,
      durationMs: 5000,
    });
  });

  it('appends a tagged entry when no entry has its tag', () => {
    const queue: ToastEntry[] = [{ id: 1, text: 'Скопировано' }];

    const next = pushToast(queue, 'Кадр убран', 2, { tag: 'remove' });

    expect(next).toEqual([
      { id: 1, text: 'Скопировано' },
      { id: 2, text: 'Кадр убран', tag: 'remove' },
    ]);
  });

  it('appends an untagged entry when the last entry has the same text but a tag', () => {
    const queue: ToastEntry[] = [{ id: 1, text: 'Кадр убран', tag: 'remove' }];

    const next = pushToast(queue, 'Кадр убран', 2);

    expect(next.map((e) => e.id)).toEqual([1, 2]);
  });
});

describe('shiftToast', () => {
  it('shows the next message when the shown one hides', () => {
    const queue: ToastEntry[] = [
      { id: 1, text: 'Скопировано' },
      { id: 2, text: 'Сохранено' },
    ];

    expect(shiftToast(queue)).toEqual([{ id: 2, text: 'Сохранено' }]);
  });

  it('returns an empty queue when nothing is queued', () => {
    expect(shiftToast([])).toEqual([]);
  });
});

describe('dropToast', () => {
  it('keeps the entry of another owner when an owner is given', () => {
    const queue: ToastEntry[] = [{ id: 1, text: 'Кадр убран', tag: 'remove', owner: 'b' }];

    expect(dropToast(queue, 'remove', 'a')).toBe(queue);
    expect(dropToast(queue, 'remove', 'b')).toEqual([]);
  });

  // prd 3.22.13.3: the undo toast is dropped when its carousel starts saving
  it('removes the tagged entry when it is shown', () => {
    const queue: ToastEntry[] = [
      { id: 1, text: 'Кадр убран', tag: 'remove' },
      { id: 2, text: 'Скопировано' },
    ];

    expect(dropToast(queue, 'remove')).toEqual([{ id: 2, text: 'Скопировано' }]);
  });

  it('returns the same queue when no entry has the tag', () => {
    const queue: ToastEntry[] = [{ id: 1, text: 'Скопировано' }];

    expect(dropToast(queue, 'remove')).toBe(queue);
  });
});
