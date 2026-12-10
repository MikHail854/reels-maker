import { type FocusEvent, useEffect, useRef, useState } from 'react';

import type { ToastAction } from './toastQueue';

/** prd 3.22 (T56): a toast hides itself after 2 s. */
export const TOAST_DURATION_MS = 2000;

/** Countdown step of a toast, ms. */
const TICK_MS = 100;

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
 * A toast with an action shows its countdown (seconds left and a shrinking bar). While the focus
 * is inside the pill the countdown is paused; it continues from where it stopped (WCAG 2.2.1).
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
  const [focused, setFocused] = useState(false);
  const [leftMs, setLeftMs] = useState(durationMs);
  // A new message (or its action button removed by the next one, without a blur event) starts
  // a fresh countdown and drops the pause (derived state), so the next toast is not stuck.
  const [shownOf, setShownOf] = useState<{ message: string | null; id: number | undefined }>({
    message,
    id: messageId,
  });
  if (shownOf.message !== message || shownOf.id !== messageId) {
    setShownOf({ message, id: messageId });
    setFocused(false);
    setLeftMs(durationMs);
  }
  // Keyboard focus inside the pill pauses the countdown (WCAG 2.2.1); hover does not (owner
  // 2026-12-10: the visible countdown tells how long is left).
  const paused = focused;
  const leftRef = useRef(leftMs);
  useEffect(() => {
    leftRef.current = leftMs; // read by the countdown effect below when it (re)starts
  }, [leftMs]);
  useEffect(() => {
    if (message === null || paused) return;
    const from = leftRef.current;
    const start = Date.now();
    const timer = setInterval(() => {
      const left = from - (Date.now() - start);
      if (left <= 0) {
        clearInterval(timer);
        onHideRef.current();
      } else {
        setLeftMs(left);
      }
    }, TICK_MS);
    return () => {
      clearInterval(timer);
    };
  }, [message, messageId, paused]);
  const onBlur = (event: FocusEvent<HTMLElement>): void => {
    if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
  };
  const seconds = Math.max(1, Math.ceil(leftMs / 1000));

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-6 z-50 flex justify-center px-4"
    >
      {message !== null && (
        <p
          onFocus={() => {
            setFocused(true);
          }}
          onBlur={onBlur}
          data-testid="toast"
          data-paused={paused}
          className="pointer-events-auto relative flex items-center gap-3 overflow-hidden rounded-btn bg-primary px-4 py-2.5 text-sm font-medium text-primary-fg shadow-panel"
        >
          {action !== undefined && (
            // Visible countdown of an action toast (owner 2026-12-10); not announced each second.
            <span
              aria-hidden="true"
              className="-ml-1 flex size-6 shrink-0 items-center justify-center rounded-full border-2 border-primary-fg/60 text-xs tabular-nums"
              data-testid="toast-countdown"
            >
              {seconds}
            </span>
          )}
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
          {action !== undefined && (
            <span
              aria-hidden="true"
              className="absolute bottom-0 left-0 h-0.5 bg-primary-fg/60"
              style={{ width: `${String((leftMs / durationMs) * 100)}%` }}
              data-testid="toast-countdown-bar"
            />
          )}
        </p>
      )}
    </div>
  );
}
