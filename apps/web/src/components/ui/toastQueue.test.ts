import { describe, expect, it } from 'vitest';

import { pushToast, shiftToast, type ToastEntry } from './toastQueue';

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
