/**
 * Queue of toast messages (prd 3.22, T66): notices of different sources (caption «Скопировано»,
 * carousel save outcomes) share one toast and are shown one after another, so hiding one never
 * drops another. Pushing the text that is already last in the queue does not queue a duplicate:
 * the entry gets a new id instead, which restarts its 2 s timer when it is the one shown (a
 * repeated «Скопировано»).
 */
import { useCallback, useRef, useState } from 'react';

/** One queued message; `id` changes whenever its timer must restart. */
export type ToastEntry = { readonly id: number; readonly text: string };

/** Queue with `text` added (or its last equal entry renewed with `id`). */
export function pushToast(
  queue: ReadonlyArray<ToastEntry>,
  text: string,
  id: number,
): ReadonlyArray<ToastEntry> {
  const last = queue.at(-1);
  if (last?.text === text) return [...queue.slice(0, -1), { id, text }];
  return [...queue, { id, text }];
}

/** Queue without its head (the shown message hid itself). */
export function shiftToast(queue: ReadonlyArray<ToastEntry>): ReadonlyArray<ToastEntry> {
  return queue.slice(1);
}

/** What a screen needs to drive one {@link Toast} from several sources. */
export type ToastQueue = {
  /** The message shown now, or null. */
  readonly current: ToastEntry | null;
  readonly push: (text: string) => void;
  /** The shown message hid itself (pass as the toast's `onHide`). */
  readonly hide: () => void;
};

/** State of a toast queue (see the module comment). */
export function useToastQueue(): ToastQueue {
  const [queue, setQueue] = useState<ReadonlyArray<ToastEntry>>([]);
  const nextId = useRef(0);
  const push = useCallback((text: string) => {
    nextId.current += 1;
    const id = nextId.current;
    setQueue((q) => pushToast(q, text, id));
  }, []);
  const hide = useCallback(() => {
    setQueue(shiftToast);
  }, []);
  return { current: queue[0] ?? null, push, hide };
}
