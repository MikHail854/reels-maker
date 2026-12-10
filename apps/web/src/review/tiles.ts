/**
 * Slide tile proportions of the review (prd 3.22.3, 3.22.13.2): tiles have a fixed width (160 px on
 * desktop, 128 px on phones) and the slide format's aspect (4:5 → 200 px high, 3:4 → 213, 1:1 →
 * 160); for «Без обрезки» the photo's own oriented aspect, its height clamped to 120–214 px at the
 * 160 px width.
 */
import { formatAspect, type SlideFormat } from '@trip-pack/core';

/** Tile width on desktop, CSS px (design board). */
export const TILE_WIDTH_PX = 160;
/** Height range of an `original` tile at {@link TILE_WIDTH_PX}, CSS px (design board). */
export const ORIGINAL_TILE_MIN_HEIGHT_PX = 120;
export const ORIGINAL_TILE_MAX_HEIGHT_PX = 214;

/** Fallback aspect when the photo size is unknown (the default 4:5 format). */
const FALLBACK_ASPECT = 0.8;

/**
 * Tile aspect `w/h` of a slide in `format`: the format aspect for fixed formats; for `original`
 * the photo's oriented aspect clamped so the tile height stays within 120–214 px at 160 px wide.
 */
export function tileAspect(format: SlideFormat, widthPx?: number, heightPx?: number): number {
  const fixed = formatAspect(format);
  if (fixed !== null) return fixed;
  if (widthPx === undefined || heightPx === undefined || widthPx <= 0 || heightPx <= 0) {
    return FALLBACK_ASPECT;
  }
  const min = TILE_WIDTH_PX / ORIGINAL_TILE_MAX_HEIGHT_PX;
  const max = TILE_WIDTH_PX / ORIGINAL_TILE_MIN_HEIGHT_PX;
  return Math.min(max, Math.max(min, widthPx / heightPx));
}
