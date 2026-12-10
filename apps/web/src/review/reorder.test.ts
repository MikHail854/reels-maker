import { describe, expect, it } from 'vitest';

import { dropIndex, type ListGeometry, moved } from './reorder';

/** Three 100 px rows from y = 0, list 0..300 × 0..500. */
const LIST: ListGeometry = { left: 0, right: 500, top: 0, bottom: 300, midpoints: [50, 150, 250] };

describe('dropIndex', () => {
  // prd 3.22.6.6
  it('returns the index among the other rows when the pointer is inside the list', () => {
    const down = dropIndex(LIST, 0, 10, 260);
    const up = dropIndex(LIST, 2, 10, 40);

    expect([down, up]).toEqual([2, 0]);
  });

  it('keeps the index of the dragged row when the pointer stays over it', () => {
    const index = dropIndex(LIST, 1, 10, 150);

    expect(index).toBe(1);
  });

  // prd 3.22.6.6: a drop outside the group is refused
  it('returns null when the pointer leaves the list', () => {
    const below = dropIndex(LIST, 0, 10, 301);
    const aside = dropIndex(LIST, 0, 501, 100);

    expect([below, aside]).toEqual([null, null]);
  });
});

describe('moved', () => {
  it('moves the element to the target index when previewing a drag', () => {
    const list = moved(['a', 'b', 'c'], 0, 2);

    expect(list).toEqual(['b', 'c', 'a']);
  });
});
