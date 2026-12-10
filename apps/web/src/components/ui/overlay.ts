import type { KeyboardEvent } from 'react';

/** Gap between the anchor and the panel, and the panel's minimum distance to the viewport edge. */
const GAP_PX = 8;

/**
 * Handles Esc (closes; stops here so an enclosing dialog stays open) and otherwise traps Tab.
 */
export function escapeOrTrap(
  onClose: () => void,
  trap: (event: KeyboardEvent<HTMLElement>) => void,
): (event: KeyboardEvent<HTMLElement>) => void {
  return (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    trap(event);
  };
}

export type PopoverPosition = { readonly top: number; readonly left: number };

/**
 * Panel position under the anchor, above it when it does not fit below, else pinned inside the
 * viewport (8 px from the bottom, top edge never above 8 px); kept inside horizontally.
 */
export function popoverPosition(
  anchor: Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right'>,
  panel: { readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number },
  align: 'start' | 'end',
): PopoverPosition {
  const wanted = align === 'end' ? anchor.right - panel.width : anchor.left;
  const left = Math.max(GAP_PX, Math.min(wanted, viewport.width - panel.width - GAP_PX));
  const below = anchor.bottom + GAP_PX;
  const above = anchor.top - GAP_PX - panel.height;
  const fitsBelow = below + panel.height <= viewport.height - GAP_PX;
  // Fits neither side: pinned to the viewport bottom (top edge kept visible), never overflowing.
  const pinned = Math.max(GAP_PX, viewport.height - panel.height - GAP_PX);
  const top = fitsBelow ? below : above >= GAP_PX ? above : pinned;
  return { top, left };
}
