/**
 * Pointer drag of a carousel row within its day group (prd 3.22.6.6): pure geometry, so the
 * screen only measures rows. A drop outside the group's list is refused (`null`).
 */

/** A vertical list measured at drag start (viewport px). */
export type ListGeometry = {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  /** Vertical centre of each row, in list order. */
  readonly midpoints: ReadonlyArray<number>;
};

/**
 * Target index of the row dragged from `from` when the pointer is at (`x`, `y`): the number of
 * other rows whose centre lies above `y` (the index after removing the dragged row, as
 * `moveCarousel` expects). `null` when the pointer is outside the list (drop refused).
 */
export function dropIndex(
  geometry: ListGeometry,
  from: number,
  x: number,
  y: number,
): number | null {
  const { left, right, top, bottom, midpoints } = geometry;
  if (x < left || x > right || y < top || y > bottom) return null;
  return midpoints.filter((mid, i) => i !== from && mid < y).length;
}

/** `list` with the element at `from` moved to `to` (display preview while dragging). */
export function moved<T>(list: ReadonlyArray<T>, from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item === undefined) return next;
  next.splice(to, 0, item);
  return next;
}
