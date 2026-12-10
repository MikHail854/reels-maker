import { describe, expect, it } from 'vitest';

import {
  DRAG_START_PX,
  EDGE_SCROLL_MAX_STEP_PX,
  edgeScrollStep,
  focusAfterRemoval,
  movedBeyond,
  previewShift,
  stripDropIndex,
  TOUCH_HOLD_MS,
  TOUCH_SLOP_PX,
} from './stripDrop';

/** Four 160 px tiles with an 8 px gap: centres in strip-content px. */
const CENTRES = [80, 248, 416, 584];

describe('strip drag thresholds', () => {
  // prd 3.22.13.4: 6 px for mouse / pen, 400 ms hold within 8 px for touch
  it('uses the PRD thresholds when a press becomes a drag', () => {
    expect([DRAG_START_PX, TOUCH_HOLD_MS, TOUCH_SLOP_PX]).toEqual([6, 400, 8]);
  });
});

describe('movedBeyond', () => {
  // prd 3.22.13.4
  it('starts a mouse drag when the press moved 6 px', () => {
    expect(movedBeyond(6, 0, DRAG_START_PX)).toBe(true);
  });

  it('keeps a click when the press moved less than 6 px', () => {
    expect(movedBeyond(3, 4.9, DRAG_START_PX)).toBe(false);
  });

  it('measures the diagonal distance when both axes moved', () => {
    expect(movedBeyond(6, 8, 10)).toBe(true);
  });
});

describe('stripDropIndex', () => {
  // prd 3.22.13.4: dropping before the first tile makes the photo the cover (index 0)
  it('returns 0 when the third tile is dragged left of the first centre', () => {
    expect(stripDropIndex(CENTRES, 2, 40)).toBe(0);
  });

  it('keeps the source index when the tile has not passed a neighbour centre', () => {
    expect(stripDropIndex(CENTRES, 1, 300)).toBe(1);
  });

  it('returns the last index when the tile is dragged past the last centre', () => {
    expect(stripDropIndex(CENTRES, 0, 700)).toBe(3);
  });

  it('ignores the dragged tile centre when counting', () => {
    expect(stripDropIndex(CENTRES, 0, 260)).toBe(1);
  });
});

describe('previewShift', () => {
  // prd 3.22.13.4: the other tiles shift to preview the drop slot
  it('shifts the tiles between the slots left when the tile is dragged right', () => {
    const shifts = [0, 1, 2, 3].map((i) => previewShift(i, 0, 2, 168));

    expect(shifts).toEqual([0, -168, -168, 0]);
  });

  it('shifts the tiles between the slots right when the tile is dragged left', () => {
    const shifts = [0, 1, 2, 3].map((i) => previewShift(i, 3, 1, 168));

    expect(shifts).toEqual([0, 168, 168, 0]);
  });

  it('shifts nothing when the drop slot is the source', () => {
    const shifts = [0, 1, 2, 3].map((i) => previewShift(i, 1, 1, 168));

    expect(shifts).toEqual([0, 0, 0, 0]);
  });
});

describe('edgeScrollStep', () => {
  // prd 3.22.13.4: auto-scroll within 40 px of the strip edges
  it('scrolls left when the pointer is within 40 px of the left edge', () => {
    expect(edgeScrollStep(120, 100, 500)).toBeLessThan(0);
  });

  it('scrolls right when the pointer is within 40 px of the right edge', () => {
    expect(edgeScrollStep(480, 100, 500)).toBeGreaterThan(0);
  });

  it('does not scroll when the pointer is farther than 40 px from both edges', () => {
    expect([edgeScrollStep(140, 100, 500), edgeScrollStep(460, 100, 500)]).toEqual([0, 0]);
  });

  it('scrolls at the maximum step when the pointer is past the edge', () => {
    expect([edgeScrollStep(50, 100, 500), edgeScrollStep(600, 100, 500)]).toEqual([
      -EDGE_SCROLL_MAX_STEP_PX,
      EDGE_SCROLL_MAX_STEP_PX,
    ]);
  });

  it('scrolls at least 1 px when the pointer just entered the edge band', () => {
    expect(edgeScrollStep(139.9, 100, 500)).toBe(-1);
  });
});

describe('focusAfterRemoval', () => {
  // prd 3.22.13.3: focus the next tile, else the previous, else «Добавить фото»
  it('returns the next slide when a middle slide is removed', () => {
    expect(focusAfterRemoval(['a', 'b', 'c'], 'b')).toBe('c');
  });

  it('returns the previous slide when the last slide is removed', () => {
    expect(focusAfterRemoval(['a', 'b', 'c'], 'c')).toBe('b');
  });

  it('returns null when no other slide is left', () => {
    expect(focusAfterRemoval(['a'], 'a')).toBeNull();
  });

  it('returns null when the slide is not in the order', () => {
    expect(focusAfterRemoval(['a', 'b'], 'x')).toBeNull();
  });
});
