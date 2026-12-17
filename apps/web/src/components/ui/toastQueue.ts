/**
 * Queue of toast messages (prd 3.22, T66): notices of different sources (caption «Скопировано»,
 * carousel save outcomes) share one toast and are shown one after another, so hiding one never
 * drops another. Pushing the text that is already last in the queue does not queue a duplicate:
 * the entry gets a new id instead, which restarts its 2 s timer when it is the one shown (a
 * repeated «Скопировано»).
 *
 * An entry may carry an action button and its own duration (prd 3.22.13.3: «Кадр убран» with
 * «Вернуть» for 5 s) and a `tag`: a newer entry with the same tag replaces the older one in place
 * (only the last removal is undoable), restarting its timer when it is the one shown.
 */
import { useCallback, useRef, useState } from 'react';

/** Button of a toast (e.g. «Вернуть»); the toast hides after the click. */
export type ToastAction = { readonly label: string; readonly onClick: () => void };

/** Optional parts of a toast entry. */
export type ToastOptions = {
  readonly action?: ToastAction;
  /** Shown this long instead of the default 2 s. */
  readonly durationMs?: number;
  /** Entries with the same tag replace each other (see the module comment). */
  readonly tag?: string;
  /** Who pushed the tagged entry: lets `drop` spare a newer one of another source. */
  readonly owner?: string;
};

/** One queued message; `id` changes whenever its timer must restart. */
export type ToastEntry = ToastOptions & { readonly id: number; readonly text: string };

/**
 * Queue with `text` added: a tagged entry replaces the queued entry with the same tag, an untagged
 * one renews the last entry when it has the same text (and no tag), else it is appended.
 */
export function pushToast(
  queue: ReadonlyArray<ToastEntry>,
  text: string,
  id: number,
  options: ToastOptions = {},
): ReadonlyArray<ToastEntry> {
  const entry: ToastEntry = { ...options, id, text };
  if (options.tag !== undefined) {
    const at = queue.findIndex((e) => e.tag === options.tag);
    if (at >= 0) return queue.map((e, i) => (i === at ? entry : e));
    return [...queue, entry];
  }
  const last = queue.at(-1);
  if (last?.text === text && last.tag === undefined) return [...queue.slice(0, -1), entry];
  return [...queue, entry];
}

/** Queue without its head (the shown message hid itself). */
export function shiftToast(queue: ReadonlyArray<ToastEntry>): ReadonlyArray<ToastEntry> {
  return queue.slice(1);
}

/**
 * Queue without the entries tagged `tag` (e.g. an undo that is no longer allowed); with `owner`,
 * only those pushed by it.
 */
export function dropToast(
  queue: ReadonlyArray<ToastEntry>,
  tag: string,
  owner?: string,
): ReadonlyArray<ToastEntry> {
  const dropped = (e: ToastEntry): boolean =>
    e.tag === tag && (owner === undefined || e.owner === owner);
  return queue.some(dropped) ? queue.filter((e) => !dropped(e)) : queue;
}

/** What a screen needs to drive one {@link Toast} from several sources. */
export type ToastQueue = {
  /** The message shown now, or null. */
  readonly current: ToastEntry | null;
  readonly push: (text: string, options?: ToastOptions) => void;
  /** The shown message hid itself (pass as the toast's `onHide`). */
  readonly hide: () => void;
  /** Drops the entries tagged `tag` (of `owner` when given), shown or queued. */
  readonly drop: (tag: string, owner?: string) => void;
};

/** State of a toast queue (see the module comment). */
export function useToastQueue(): ToastQueue {
  const [queue, setQueue] = useState<ReadonlyArray<ToastEntry>>([]);
  const nextId = useRef(0);
  const push = useCallback((text: string, options?: ToastOptions) => {
    nextId.current += 1;
    const id = nextId.current;
    setQueue((q) => pushToast(q, text, id, options));
  }, []);
  const hide = useCallback(() => {
    setQueue(shiftToast);
  }, []);
  const drop = useCallback((tag: string, owner?: string) => {
    setQueue((q) => dropToast(q, tag, owner));
  }, []);
  return { current: queue[0] ?? null, push, hide, drop };
}
