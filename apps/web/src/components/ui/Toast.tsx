import { useEffect, useRef } from 'react';

/** prd 3.22 (T56): a toast hides itself after 2 s. */
export const TOAST_DURATION_MS = 2000;

export type ToastProps = {
  /** Text to announce; `null` hides the toast. A new message restarts the timer. */
  readonly message: string | null;
  /** Identity of the message (a toast queue entry id): a new id restarts the timer too. */
  readonly messageId?: number;
  readonly onHide: () => void;
  readonly durationMs?: number;
};

/**
 * Short confirmation at the bottom of the screen. The polite live region is always mounted, so
 * screen readers announce each new message; the visible pill exists only while there is one.
 */
export function Toast({ message, messageId, onHide, durationMs = TOAST_DURATION_MS }: ToastProps) {
  // Latest callback in a ref: a parent re-render with a new `onHide` must not restart the timer.
  const onHideRef = useRef(onHide);
  useEffect(() => {
    onHideRef.current = onHide;
  }, [onHide]);
  useEffect(() => {
    if (message === null) return;
    const timer = setTimeout(() => {
      onHideRef.current();
    }, durationMs);
    return () => {
      clearTimeout(timer);
    };
  }, [message, messageId, durationMs]);

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-6 z-50 flex justify-center px-4"
    >
      {message !== null && (
        <p className="rounded-btn bg-primary px-4 py-2.5 text-sm font-medium text-primary-fg shadow-panel">
          {message}
        </p>
      )}
    </div>
  );
}
