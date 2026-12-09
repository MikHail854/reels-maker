import { type KeyboardEvent, type RefObject, useEffect } from 'react';

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => !el.hasAttribute('inert'),
  );
}

/**
 * Modal focus management (reels-conventions §5, prd 3.11.5): moves focus into the dialog on open,
 * restores it to the previously focused element on close, and returns a `keydown` handler for
 * the dialog root that traps Tab inside it.
 */
export function useDialogFocus(
  ref: RefObject<HTMLElement | null>,
): (event: KeyboardEvent<HTMLElement>) => void {
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const root = ref.current;
    if (root !== null) (focusables(root)[0] ?? root).focus();
    return () => {
      if (previous?.isConnected === true) previous.focus();
    };
  }, [ref]);

  return (event) => {
    const root = ref.current;
    if (event.key !== 'Tab' || root === null) return;
    const list = focusables(root);
    const first = list[0];
    const last = list[list.length - 1];
    if (first === undefined || last === undefined) {
      event.preventDefault();
      return;
    }
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !root.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !root.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  };
}
