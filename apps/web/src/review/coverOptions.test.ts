import type { Carousel, Slide } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import { visibleCoverOptions } from './coverOptions';

function slide(itemId: string): Slide {
  return {
    itemId,
    mode: 'crop',
    crop: { x: 0, y: 0, w: 1, h: 1 },
    color: { wbGain: [1, 1, 1], exposureGain: 1 },
  };
}

function carousel(slides: ReadonlyArray<string>, coverOptions: ReadonlyArray<string>): Carousel {
  return { coverId: slides[0] ?? '', slides: slides.map(slide), coverOptions };
}

describe('visibleCoverOptions', () => {
  // prd 3.16.7
  it('lists up to 4 options without the cover when the automatic cover is current', () => {
    const c = carousel(['a', 'b', 'c', 'd', 'e', 'f'], ['a', 'b', 'c', 'd', 'e']);

    const options = visibleCoverOptions(c);

    expect(options).toEqual([
      { itemId: 'b', index: 1 },
      { itemId: 'c', index: 2 },
      { itemId: 'd', index: 3 },
      { itemId: 'e', index: 4 },
    ]);
  });

  // prd 3.16.7: the old automatic cover stays offered after the user changes the cover
  it('keeps the automatic order and offers the old cover when the user chose another cover', () => {
    const c = carousel(['c', 'a', 'b', 'd', 'e'], ['a', 'b', 'c', 'd', 'e']);

    const options = visibleCoverOptions(c);

    expect(options.map((o) => o.itemId)).toEqual(['a', 'b', 'd', 'e']);
    expect(options.map((o) => o.index)).toEqual([1, 2, 3, 4]);
  });

  // prd 3.16.7
  it('skips options that are no longer slides when the user removed or replaced them', () => {
    const c = carousel(['a', 'c', 'x'], ['a', 'b', 'c', 'd', 'e']);

    const options = visibleCoverOptions(c);

    expect(options).toEqual([{ itemId: 'c', index: 1 }]);
  });

  // prd 3.16.7
  it('returns nothing when only the cover is an option', () => {
    const c = carousel(['a', 'b'], ['a']);

    const options = visibleCoverOptions(c);

    expect(options).toEqual([]);
  });

  // prd 2.3: coverOptions default to [] (older plans)
  it('returns nothing when the carousel has no cover options', () => {
    const c = carousel(['a', 'b', 'c'], []);

    const options = visibleCoverOptions(c);

    expect(options).toEqual([]);
  });
});
