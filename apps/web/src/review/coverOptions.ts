import type { Carousel } from '@trip-pack/core';

/** Maximum cover options shown in the carousel editor (prd 3.16.7). */
export const COVER_OPTIONS_SHOWN = 4; // prd 3.16.7

/** A cover option of the editor row: the slide id and its current 0-based slide index. */
export type CoverOption = { readonly itemId: string; readonly index: number };

/**
 * Cover options shown above the slides (prd 3.16.7): `carousel.coverOptions` that are still slides
 * and are not the current cover, in that order, at most {@link COVER_OPTIONS_SHOWN}.
 */
export function visibleCoverOptions(carousel: Carousel): CoverOption[] {
  const indexOf = new Map(carousel.slides.map((s, i) => [s.itemId, i]));
  return carousel.coverOptions
    .flatMap((itemId) => {
      const index = indexOf.get(itemId);
      return index === undefined || itemId === carousel.coverId ? [] : [{ itemId, index }];
    })
    .slice(0, COVER_OPTIONS_SHOWN);
}
