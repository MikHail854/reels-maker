/** Worker-local scratch surface. Only the last size is retained. Reads are synchronous. */
export function createPixelReader(highQuality = false) {
  let ctx: OffscreenCanvasRenderingContext2D | null = null;
  return (source: ImageBitmap | OffscreenCanvas, width = source.width, height = source.height) => {
    if (
      !ctx ||
      ctx.canvas.width !== width ||
      ctx.canvas.height !== height ||
      ctx.isContextLost?.()
    ) {
      ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('2d context unavailable');
      if (highQuality) ctx.imageSmoothingQuality = 'high';
    } else {
      // Transparent source pixels must never inherit the previous frame.
      ctx.clearRect(0, 0, width, height);
    }
    ctx.drawImage(source, 0, 0, width, height);
    const { data } = ctx.getImageData(0, 0, width, height);
    return { data, width, height };
  };
}
