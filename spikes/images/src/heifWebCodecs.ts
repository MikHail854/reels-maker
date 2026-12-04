/**
 * Experimental HEIC path without libheif: feed the HEIF `hvc1` items (thumbnail, or every tile of
 * the primary `grid`) to a WebCodecs `VideoDecoder` (hardware HEVC where the OS/browser has it)
 * and compose the tiles on an OffscreenCanvas directly at the target size. Each HEIF tile is an
 * independent IDR picture in length-prefixed NAL format, i.e. exactly an MP4 `hvc1` key sample.
 * Every VideoFrame is closed right after drawing (conventions §4).
 */
import { type HevcImage, type HevcItem, hevcCodecString } from './heifBoxes';

/** Never enqueue while the decoder holds more than this (conventions §4). */
const MAX_DECODE_QUEUE = 4;

export type HevcSupport = {
  config: VideoDecoderConfig | null;
  codecTried: string;
  mainFallback: boolean;
};

/**
 * iPhone HEIC items are Main Still Picture (`hvc1.3.E.L90.B0`). Some decoders only advertise
 * Main: the bitstream is Main-compatible, so we retry with a Main codec string (same `hvcC`).
 */
export async function hevcDecoderConfig(item: HevcItem): Promise<HevcSupport> {
  const exact = hevcCodecString(item.hvcC);
  const level = item.hvcC[12] ?? 93;
  const main = `hvc1.1.6.L${String(level)}.B0`;
  for (const [codec, mainFallback] of [
    [exact, false],
    [main, true],
  ] as const) {
    const config: VideoDecoderConfig = {
      codec,
      description: item.hvcC,
      codedWidth: item.widthPx,
      codedHeight: item.heightPx,
    };
    const r = await VideoDecoder.isConfigSupported(config).catch(() => null);
    if (r?.supported) return { config, codecTried: codec, mainFallback };
  }
  return { config: null, codecTried: exact, mainFallback: false };
}

/** Decodes `items` in order with one decoder; `draw` receives each frame (closed afterwards). */
export async function decodeHevcItems(
  items: ReadonlyArray<HevcItem>,
  config: VideoDecoderConfig,
  draw: (frame: VideoFrame, index: number) => void,
): Promise<void> {
  const st: { failure: Error | null } = { failure: null };
  const toError = (e: unknown): Error => (e instanceof Error ? e : new Error(String(e)));
  const decoder = new VideoDecoder({
    output: (frame) => {
      try {
        draw(frame, frame.timestamp);
      } catch (e) {
        st.failure ??= toError(e);
      } finally {
        frame.close();
      }
    },
    error: (e) => {
      st.failure ??= e;
    },
  });
  try {
    decoder.configure(config);
    for (const [i, item] of items.entries()) {
      if (st.failure) break;
      while (decoder.decodeQueueSize > MAX_DECODE_QUEUE) {
        await new Promise((r) => decoder.addEventListener('dequeue', r, { once: true }));
      }
      decoder.decode(new EncodedVideoChunk({ type: 'key', timestamp: i, data: item.data }));
    }
    await decoder.flush();
    if (st.failure) throw st.failure;
  } finally {
    if (decoder.state !== 'closed') decoder.close();
  }
}

/** Applies a counter-clockwise `irot` rotation to a canvas (new canvas when rotated). */
function rotated(src: OffscreenCanvas, rotationDeg: number): OffscreenCanvas {
  if (rotationDeg === 0) return src;
  const swap = rotationDeg === 90 || rotationDeg === 270;
  const out = new OffscreenCanvas(swap ? src.height : src.width, swap ? src.width : src.height);
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((-rotationDeg * Math.PI) / 180); // irot is anti-clockwise
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return out;
}

/** Decodes the primary image (grid or single item) straight to ≤ `longSidePx`, upright. */
export async function decodeHevcImage(
  img: HevcImage,
  config: VideoDecoderConfig,
  longSidePx: number,
): Promise<OffscreenCanvas> {
  const scale = Math.min(1, longSidePx / Math.max(img.widthPx, img.heightPx));
  const canvas = new OffscreenCanvas(
    Math.max(1, Math.round(img.widthPx * scale)),
    Math.max(1, Math.round(img.heightPx * scale)),
  );
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  ctx.imageSmoothingQuality = 'medium';
  const tw = img.tiles[0]?.widthPx ?? img.widthPx;
  const th = img.tiles[0]?.heightPx ?? img.heightPx;
  await decodeHevcItems(img.tiles, config, (frame, i) => {
    const col = i % img.columns;
    const row = Math.floor(i / img.columns);
    // Edge tiles extend past the output size; the canvas bounds crop them (grid semantics).
    ctx.drawImage(frame, col * tw * scale, row * th * scale, tw * scale, th * scale);
  });
  return rotated(canvas, img.rotationDeg);
}

/** Decodes a single item (e.g. the HEIF thumbnail) to a canvas at its own size, upright. */
export async function decodeHevcThumb(
  item: HevcItem,
  config: VideoDecoderConfig,
  rotationDeg: number,
): Promise<OffscreenCanvas> {
  const canvas = new OffscreenCanvas(item.widthPx, item.heightPx);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  await decodeHevcItems([item], config, (frame) => ctx.drawImage(frame, 0, 0));
  return rotated(canvas, rotationDeg);
}
