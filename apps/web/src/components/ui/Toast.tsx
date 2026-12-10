import { type FocusEvent, useEffect, useRef, useState } from 'react';

import type { ToastAction } from './toastQueue';

/** prd 3.22 (T56): a toast hides itself after 2 s. */
export const TOAST_DURATION_MS = 2000;

export type ToastProps = {
  /** Text to announce; `null` hides the toast. A new message restarts the timer. */
  readonly message: string | null;
  /** Identity of the message (a toast queue entry id): a new id restarts the timer too. */
  readonly messageId?: number;
  readonly onHide: () => void;
  readonly durationMs?: number;
  /** Button next to the text (prd 3.22.13.3 «Вернуть»): runs `onClick`, then hides the toast. */
  readonly action?: ToastAction;
};

/**
 * Short confirmation at the bottom of the screen. The polite live region is always mounted, so
 * screen readers announce each new message; the visible pill exists only while there is one. The
 * full-width container lets clicks through; only the pill takes them (its action button).
 * While the pointer is over the pill or the focus is inside it the timer is paused; it restarts
 * with the full duration when both have left (WCAG 2.2.1).
 */
export function Toast({
  message,
  messageId,
  onHide,
  durationMs = TOAST_DURATION_MS,
  action,
}: ToastProps) {
  // Latest callback in a ref: a parent re-render with a new `onHide` must not restart the timer.
  const onHideRef = useRef(onHide);
  useEffect(() => {
    onHideRef.current = onHide;
  }, [onHide]);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  // The pill unmounts, or its action button is removed by the next message, without leave / blur
  // events: reset the pause with the message (derived state), so the next toast is not stuck.
  const [pauseOf, setPauseOf] = useState<{ message: string | null; id: number | undefined }>({
    message,
    id: messageId,
  });
  if (pauseOf.message !== message || pauseOf.id !== messageId) {
    setPauseOf({ message, id: messageId });
    setHovered(false);
    setFocused(false);
  }
  const paused = hovered || focused;
  useEffect(() => {
    if (message === null || paused) return;
    const timer = setTimeout(() => {
      onHideRef.current();
    }, durationMs);
    return () => {
      clearTimeout(timer);
    };
  }, [message, messageId, durationMs, paused]);
  const onBlur = (event: FocusEvent<HTMLElement>): void => {
    if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-6 z-50 flex justify-center px-4"
    >
      {message !== null && (
        <p
          onMouseEnter={() => {
            setHovered(true);
          }}
          onMouseLeave={() => {
            setHovered(false);
          }}
          onFocus={() => {
            setFocused(true);
          }}
          onBlur={onBlur}
          data-testid="toast"
          data-paused={paused}
          className="pointer-events-auto flex items-center gap-3 rounded-btn bg-primary px-4 py-2.5 text-sm font-medium text-primary-fg shadow-panel"
        >
          <span>{message}</span>
          {action !== undefined && (
            <button
              type="button"
              onClick={() => {
                action.onClick();
                onHideRef.current();
              }}
              // The pill is ink-coloured: the focus ring takes the pill's text colour.
              className="-my-1.5 -mr-2 min-h-8 rounded-ctl px-2 font-semibold underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-primary-fg"
              data-testid="toast-action"
            >
              {action.label}
            </button>
          )}
        </p>
      )}
    </div>
  );
}
