/**
 * Pure geometry of the slide-strip drag (prd 3.22.13.4): when a pointer press becomes a drag, the
 * drop slot of the dragged tile, how far the other tiles shift to preview it, and the edge
 * auto-scroll step. Positions are strip-content px (viewport x − strip left + scrollLeft), so a
 * scrolled strip keeps the geometry measured at drag start.
 */

/** prd 3.22.13.4: a mouse / pen press becomes a drag after moving ≥ 6 px. */
export const DRAG_START_PX = 6;
/** prd 3.22.13.4: a touch press becomes a drag after 400 ms … */
export const TOUCH_HOLD_MS = 400;
/** … without moving more than 8 px (a larger move is a swipe that scrolls the strip). */
export const TOUCH_SLOP_PX = 8;
/** prd 3.22.13.4: the strip auto-scrolls while the pointer is within 40 px of its edge. */
export const EDGE_SCROLL_PX = 40;
/** Fastest auto-scroll step (px per animation frame), reached at the very edge. */
export const EDGE_SCROLL_MAX_STEP_PX = 12;

/** True when a press moved (`dx`, `dy` px) at least `thresholdPx` away from its start. */
export function movedBeyond(dx: number, dy: number, thresholdPx: number): boolean {
  return Math.hypot(dx, dy) >= thresholdPx;
}

/**
 * Target index of the tile dragged from `from` whose centre is now at `x` (strip-content px):
 * the number of other tiles whose centre lies left of `x` — the index after removing the dragged
 * tile, as `moveSlide` expects. `centres` are the tile centres at drag start, in strip order.
 */
export function stripDropIndex(centres: ReadonlyArray<number>, from: number, x: number): number {
  return centres.filter((c, i) => i !== from && c < x).length;
}

/**
 * Horizontal shift (px) of the tile at `index` that previews dropping the tile from `from` at
 * `over`: the tiles between the two slots make room by the dragged tile's width plus the gap
 * (`stepPx`); the dragged tile itself follows the pointer and is not shifted here.
 */
export function previewShift(index: number, from: number, over: number, stepPx: number): number {
  if (index === from) return 0;
  if (over > from && index > from && index <= over) return -stepPx;
  if (over < from && index >= over && index < from) return stepPx;
  return 0;
}

/**
 * Auto-scroll step (px, negative = to the left) while the pointer is at viewport `x` over a strip
 * spanning `left`..`right`: 0 outside the 40 px edge bands, growing linearly to
 * {@link EDGE_SCROLL_MAX_STEP_PX} at (and past) the edge.
 */
export function edgeScrollStep(x: number, left: number, right: number): number {
  const speed = (into: number): number =>
    Math.max(1, Math.round(EDGE_SCROLL_MAX_STEP_PX * Math.min(1, into / EDGE_SCROLL_PX)));
  const intoLeft = left + EDGE_SCROLL_PX - x;
  if (intoLeft > 0) return -speed(intoLeft);
  const intoRight = x - (right - EDGE_SCROLL_PX);
  if (intoRight > 0) return speed(intoRight);
  return 0;
}

/**
 * Item id that should get the focus after `itemId` is removed from `order` (prd 3.22.13.3): the
 * next slide, else the previous one; `null` = none left (focus «Добавить фото»).
 */
export function focusAfterRemoval(order: ReadonlyArray<string>, itemId: string): string | null {
  const i = order.indexOf(itemId);
  if (i < 0) return null;
  return order[i + 1] ?? order[i - 1] ?? null;
}
