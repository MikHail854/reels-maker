import { useEffect, useId, useRef, useState } from 'react';

/** A click this soon after a Space keyup is its synthesized activation (engineering value). */
const SPACE_CLICK_WINDOW_MS = 50;

type HoldButtonProps = {
  readonly label: string;
  /** Usage hint read by screen readers (`aria-describedby`), e.g. «Удерживайте, чтобы сравнить». */
  readonly hint: string;
  /** Called with true while the button is held and false once released. */
  readonly onHold: (held: boolean) => void;
  readonly className: string;
  readonly testId: string;
};

/**
 * Press-and-hold button («До/после», prd 3.20.7): held while a pointer is down on it (released on
 * up / leave / cancel) or while Space is down with the button focused (released on keyup / blur).
 * A click without a pointer (`detail === 0`: screen-reader activation, Enter) toggles the hold
 * instead, so assistive technology can use it too; a click a browser synthesizes right after the
 * Space keyup is ignored. `aria-pressed` reflects the hold. Holding never writes overrides: it only
 * reports the state.
 */
export function HoldButton({ label, hint, onHold, className, testId }: HoldButtonProps) {
  const [held, setHeld] = useState(false);
  const onHoldRef = useRef(onHold);
  useEffect(() => {
    onHoldRef.current = onHold;
  });
  const heldRef = useRef(false);
  /**
   * Time of the last Space keyup (event ms), null once another key is pressed: a click right after
   * it is the browser's synthesized Space activation and must not toggle.
   */
  const spaceUpAt = useRef<number | null>(null);
  const hintId = useId();

  const set = (next: boolean): void => {
    if (heldRef.current === next) return;
    heldRef.current = next;
    setHeld(next);
    onHoldRef.current(next);
  };

  // Unmounted while held: report the release so the caller does not stay in «before».
  useEffect(
    () => () => {
      if (heldRef.current) onHoldRef.current(false);
    },
    [],
  );

  return (
    <>
      <button
        type="button"
        aria-pressed={held}
        aria-describedby={hintId}
        className={`touch-none select-none ${className}`}
        data-testid={testId}
        onPointerDown={(e) => {
          if (e.button === 0) set(true);
        }}
        onPointerUp={() => {
          set(false);
        }}
        onPointerLeave={() => {
          set(false);
        }}
        onPointerCancel={() => {
          set(false);
        }}
        onKeyDown={(e) => {
          if (e.key !== ' ') {
            spaceUpAt.current = null;
            return;
          }
          e.preventDefault(); // no page scroll
          if (!e.repeat) set(true);
        }}
        onKeyUp={(e) => {
          if (e.key !== ' ') return;
          e.preventDefault();
          set(false);
          spaceUpAt.current = e.timeStamp;
        }}
        onClick={(e) => {
          if (e.detail !== 0) return; // pointer clicks: handled as a hold
          const up = spaceUpAt.current;
          spaceUpAt.current = null;
          if (up !== null && e.timeStamp - up < SPACE_CLICK_WINDOW_MS) return;
          set(!heldRef.current);
        }}
        onBlur={() => {
          set(false);
        }}
        onContextMenu={(e) => {
          e.preventDefault(); // long press on touch must not open the context menu
        }}
      >
        {label}
      </button>
      <span id={hintId} hidden>
        {hint}
      </span>
    </>
  );
}
