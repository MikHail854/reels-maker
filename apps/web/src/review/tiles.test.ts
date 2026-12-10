import { describe, expect, it } from 'vitest';

import { tileAspect, TILE_WIDTH_PX } from './tiles';

describe('tileAspect', () => {
  // prd 3.22.13.2: width 160, height 200 / 213 / 160 for 4:5 / 3:4 / 1:1
  it('uses the format aspect when the format is fixed', () => {
    const heights = (['4:5', '3:4', '1:1'] as const).map((f) =>
      Math.round(TILE_WIDTH_PX / tileAspect(f, 4000, 1000)),
    );

    expect(heights).toEqual([200, 213, 160]);
  });

  // prd 3.22.3: «Без обрезки» shows the photo's own aspect
  it('uses the photo aspect when the format is original', () => {
    const aspect = tileAspect('original', 4000, 3000);

    expect(aspect).toBeCloseTo(4 / 3);
  });

  it('clamps the tile height to 120–214 px when the photo is very wide or tall', () => {
    const wide = Math.round(TILE_WIDTH_PX / tileAspect('original', 6000, 1000));
    const tall = Math.round(TILE_WIDTH_PX / tileAspect('original', 1000, 6000));

    expect([wide, tall]).toEqual([120, 214]);
  });

  it('falls back to 4:5 when the photo size is unknown', () => {
    const aspect = tileAspect('original');

    expect(aspect).toBe(0.8);
  });
});
