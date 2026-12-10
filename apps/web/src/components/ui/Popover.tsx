import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { useDialogFocus } from './useDialogFocus';
import { escapeOrTrap, type PopoverPosition, popoverPosition } from './overlay';

export type PopoverProps = {
  readonly open: boolean;
  /** Esc and a click outside the panel call it. */
  readonly onClose: () => void;
  /** The element the panel hangs from (usually the opener button). */
  readonly anchorRef: RefObject<HTMLElement | null>;
  /** Accessible name of the panel. */
  readonly label: string;
  readonly children: ReactNode;
  /** `end`: right edges aligned (anchor on the right of a toolbar). */
  readonly align?: 'start' | 'end';
  readonly className?: string;
  readonly testId?: string;
};

function PopoverPanel({
  onClose,
  anchorRef,
  label,
  children,
  align = 'start',
  className,
  testId,
}: Omit<PopoverProps, 'open'>) {
  const ref = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(ref);
  const [pos, setPos] = useState<PopoverPosition | null>(null);

  useLayoutEffect(() => {
    const place = (): void => {
      const anchor = anchorRef.current;
      const panel = ref.current;
      if (anchor === null || panel === null) return;
      setPos(
        popoverPosition(
          anchor.getBoundingClientRect(),
          { width: panel.offsetWidth, height: panel.offsetHeight },
          { width: window.innerWidth, height: window.innerHeight },
          align,
        ),
      );
    };
    place();
    // Content size changes (e.g. an expanded section) re-place the panel.
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    if (ref.current !== null) observer?.observe(ref.current);
    window.addEventListener('resize', place);
    // Capture: scrolling any ancestor of the anchor moves it.
    window.addEventListener('scroll', place, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchorRef, align]);

  const extra = className === undefined ? '' : ` ${className}`;
  // Portal: the panel must not be trapped in the stacking context of e.g. the sticky header.
  return createPortal(
    <>
      <div
        className="fixed inset-0 z-40 bg-overlay-soft"
        aria-hidden="true"
        onMouseDown={onClose}
        data-testid={testId === undefined ? undefined : `${testId}-overlay`}
      />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={escapeOrTrap(onClose, trap)}
        // Placed after measuring; transparent (still focusable) until then.
        style={pos === null ? undefined : { top: pos.top, left: pos.left }}
        className={`fixed z-50 max-w-[calc(100vw-16px)] rounded-card bg-panel p-3 text-ink shadow-panel outline-none ${
          pos === null ? 'top-0 left-0 opacity-0' : ''
        }${extra}`}
        data-testid={testId}
      >
        {children}
      </div>
    </>,
    document.body,
  );
}

/**
 * Anchored panel (prd 3.22.1: overlay .12, panel shadow, radius 16). Esc or a click outside
 * closes it; Tab is trapped inside and focus returns to the opener on close.
 */
export function Popover({ open, ...rest }: PopoverProps) {
  if (!open) return null;
  return <PopoverPanel {...rest} />;
}
