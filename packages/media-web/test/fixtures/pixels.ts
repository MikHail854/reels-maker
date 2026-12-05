/** Pixel helpers: classify the colour at the centre of each quadrant of a bitmap/canvas. */

/** Colour class of a pixel: Red, Green, Blue, White, blacK, or ? (anything else). */
export type ColorClass = 'R' | 'G' | 'B' | 'W' | 'K' | '?';

export function classify(r: number, g: number, b: number): ColorClass {
  const hi = (v: number): boolean => v > 150;
  const lo = (v: number): boolean => v < 110;
  if (hi(r) && lo(g) && lo(b)) return 'R';
  if (lo(r) && hi(g) && lo(b)) return 'G';
  if (lo(r) && lo(g) && hi(b)) return 'B';
  if (hi(r) && hi(g) && hi(b)) return 'W';
  if (lo(r) && lo(g) && lo(b)) return 'K';
  return '?';
}

/** RGBA pixels of an image source. */
export function pixelsOf(source: ImageBitmap | OffscreenCanvas): ImageData {
  const canvas = new OffscreenCanvas(source.width, source.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  ctx.drawImage(source, 0, 0);
  return ctx.getImageData(0, 0, source.width, source.height);
}

/** Colour classes at the centres of the quadrants: [top-left, top-right, bottom-left, bottom-right]. */
export function quadrants(source: ImageBitmap | OffscreenCanvas): ColorClass[] {
  const img = pixelsOf(source);
  const at = (fx: number, fy: number): ColorClass => {
    const x = Math.floor(img.width * fx);
    const y = Math.floor(img.height * fy);
    const i = (y * img.width + x) * 4;
    return classify(img.data[i] ?? 0, img.data[i + 1] ?? 0, img.data[i + 2] ?? 0);
  };
  return [at(0.25, 0.25), at(0.75, 0.25), at(0.25, 0.75), at(0.75, 0.75)];
}
