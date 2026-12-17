/**
 * Bakes the EXIF orientation of a decoded photo into its pixels. Chrome keeps the rotation of
 * `createImageBitmap(file, { imageOrientation: 'from-image' })` as a flag: the bitmap reports the
 * upright size and draws upright, but a `bitmaprenderer` canvas ignores the flag and shows the
 * photo lying on its side, stretched into the upright box (a portrait iPhone JPEG). Copying it with
 * `createImageBitmap` keeps the flag, so it is drawn once. Takes ownership of `bitmap`.
 */
export function uprightBitmap(bitmap: ImageBitmap): ImageBitmap {
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (ctx === null) throw new Error('2d context unavailable');
    ctx.drawImage(bitmap, 0, 0);
    return canvas.transferToImageBitmap();
  } finally {
    bitmap.close();
  }
}
