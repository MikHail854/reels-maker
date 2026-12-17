/**
 * HEIC primary image via WebCodecs HEVC (prd 3.2.4, planning §3: tier 2 when the startup probe
 * passes): a single `hvc1` item or every tile of a `grid` is decoded with one `VideoDecoder` and
 * drawn straight into a canvas at the target scale (tiles at integer edges, so no seams), then the
 * item's `clap`/`irot`/`imir` are applied in `ipma` order with one canvas transform. EXIF
 * Orientation is never applied on top.
 *
 * All tiles must share one `hvcC` and one size; otherwise (or when the config is unsupported) the
 * call throws `E_DECODE_FAILED` and the caller falls back to libheif.
 */
import { AppError } from '@trip-pack/core';

import { HEVC_DECODER_SLOTS, type Semaphore, throwIfAborted } from './async';
import { malformed } from './bytes';
import { type VideoDecoderClass, decodeKeyChunks, supportedHevcConfig } from './hevcDecode';
import {
  type HeifGrid,
  type HeifItem,
  type HeifMeta,
  MAX_ITEM_BYTES,
  heifItem,
  itemHvcC,
  itemSpatialExtent,
  itemDataLength,
  parseGrid,
  readItemData,
} from './heifMeta';
import {
  context2d,
  downscaleFactor,
  drawOriented,
  heifTransformPlan,
  scaledSize,
} from './orientation';
import { assertPhotoPixels } from './pixelLimit';

/** Max bytes of a `grid` descriptor item. */
const MAX_GRID_BYTES = 64;
/** Max tiles of a grid (iPhone: 48; 4K×4K of 128 px tiles = 1024). */
export const MAX_GRID_TILES = 1024;

/**
 * Downscale filter of a HEIC decode. `fast`: one browser resize (analysis, whose metrics are tuned
 * on it). `high`: no aliasing, for images the user looks at.
 */
export type DownscaleQuality = 'fast' | 'high';

/** Options of {@link decodeHeifWithWebCodecs}. */
export type HeifWebCodecsOptions = {
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
  /** Default `fast`. */
  readonly quality?: DownscaleQuality | undefined;
  /** Injectable `VideoDecoder` (tests). */
  readonly Decoder?: VideoDecoderClass | undefined;
  /** HEVC decoder slots shared with video posters; default {@link HEVC_DECODER_SLOTS}. */
  readonly slots?: Semaphore | undefined;
};

/** Primary image as same-config HEVC tiles in row-major order. */
type TileLayout = {
  readonly grid: HeifGrid;
  readonly tiles: ReadonlyArray<HeifItem>;
  readonly tileWidthPx: number;
  readonly tileHeightPx: number;
  readonly hvcC: Uint8Array<ArrayBuffer>;
};

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Read adjacent HEVC items together. Keep their individual boundaries for VideoDecoder. */
async function readTiles(
  file: Blob,
  meta: HeifMeta,
  tiles: readonly HeifItem[],
  signal?: AbortSignal,
) {
  let budget = file.size;
  const ranges = tiles.map((tile) => {
    const length = itemDataLength(meta, tile.id, file.size);
    budget -= length;
    if (budget < 0) malformed('grid tile data exceeds the file size');
    if (length > MAX_ITEM_BYTES) malformed('item data too large');
    const loc = tile.location;
    const offset = loc?.method === 0 && loc.extents.length === 1 ? loc.extents[0]!.offset : null;
    return { id: tile.id, offset, length };
  });
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  for (let i = 0; i < ranges.length;) {
    throwIfAborted(signal);
    const { id, offset, length } = ranges[i]!;
    if (offset === null) {
      chunks.push(await readItemData(file, meta, id));
      i++;
      continue;
    }
    let end = offset + length;
    let next = i + 1;
    while (next < ranges.length) {
      const r = ranges[next]!;
      if (r.offset !== end || end + r.length - offset > 8 * 1024 * 1024) break;
      end += r.length;
      next++;
    }
    const buffer = await file.slice(offset, end).arrayBuffer();
    if (buffer.byteLength !== end - offset) malformed('item extent truncated');
    for (; i < next; i++) {
      const r = ranges[i]!;
      chunks.push(new Uint8Array(buffer, r.offset! - offset, r.length));
    }
  }
  return chunks;
}

async function tileLayout(file: Blob, meta: HeifMeta): Promise<TileLayout> {
  const primary = heifItem(meta, meta.primaryId);
  let grid: HeifGrid;
  let tiles: HeifItem[];
  if (primary.type === 'hvc1') {
    const ispe = itemSpatialExtent(primary) ?? malformed('item has no ispe');
    grid = { rows: 1, columns: 1, ...ispe };
    tiles = [primary];
  } else if (primary.type === 'grid') {
    grid = parseGrid(await readItemData(file, meta, primary.id, MAX_GRID_BYTES));
    const ids = meta.refs.get('dimg')?.get(primary.id) ?? [];
    if (grid.rows * grid.columns > MAX_GRID_TILES) malformed('grid has too many tiles');
    if (ids.length !== grid.rows * grid.columns) malformed('grid tile count mismatch');
    tiles = ids.map((id) => heifItem(meta, id));
  } else {
    return malformed(`unsupported primary item type ${primary.type}`);
  }
  const first = tiles[0] ?? malformed('no tiles');
  const size = itemSpatialExtent(first) ?? malformed('tile has no ispe');
  // The grid descriptor and the tiles carry their own sizes, apart from the checked `ispe`.
  assertPhotoPixels(grid);
  assertPhotoPixels(size);
  const hvcC = itemHvcC(first) ?? malformed('tile has no hvcC');
  for (const t of tiles) {
    const s = itemSpatialExtent(t);
    const h = itemHvcC(t);
    if (t.type !== 'hvc1' || !s || !h) malformed('tile is not a decodable hvc1 item');
    // One decoder config for the whole grid (T2 review): different hvcC → libheif fallback.
    if (s.widthPx !== size.widthPx || s.heightPx !== size.heightPx || !sameBytes(h, hvcC)) {
      malformed('grid tiles differ in hvcC or size');
    }
  }
  if (size.widthPx * grid.columns < grid.widthPx || size.heightPx * grid.rows < grid.heightPx) {
    malformed('grid tiles do not cover the output');
  }
  return { grid, tiles, tileWidthPx: size.widthPx, tileHeightPx: size.heightPx, hvcC };
}

/** Integer edge of tile `i` (no seams between neighbours). */
function edge(i: number, tilePx: number, scale: number): number {
  return Math.round(i * tilePx * scale);
}

/**
 * Halves `stage` `times` times. The browser draws a video frame with plain bilinear sampling, which
 * skips source pixels below 1/2 (jagged edges, broken small text); at exactly 1/2 the same sampling
 * averages 2×2 px, so nothing is lost.
 */
function halve(stage: OffscreenCanvas, times: number): OffscreenCanvas {
  let current = stage;
  for (let i = 0; i < times; i++) {
    const next = new OffscreenCanvas(current.width / 2, current.height / 2);
    const ctx = context2d(next);
    ctx.imageSmoothingQuality = 'low'; // bilinear
    ctx.drawImage(current, 0, 0, next.width, next.height);
    current.width = 0; // free the backing store now
    current = next;
  }
  return current;
}

/**
 * Decodes the HEIF primary image with WebCodecs, upright, long side ≤ `longSidePx`.
 * The caller owns (and must close) the returned bitmap.
 *
 * @throws AppError `E_DECODE_FAILED` (unsupported config, malformed file, decoder error, timeout),
 *   `E_CANCELLED` on abort
 */
export async function decodeHeifWithWebCodecs(
  file: Blob,
  meta: HeifMeta,
  longSidePx: number,
  options: HeifWebCodecsOptions = {},
): Promise<ImageBitmap> {
  const layout = await tileLayout(file, meta);
  const config = await supportedHevcConfig(
    layout.hvcC,
    layout.tileWidthPx,
    layout.tileHeightPx,
    options.Decoder,
  );
  if (!config) {
    throw new AppError('E_DECODE_FAILED', 'HEVC config not supported by WebCodecs', {
      details: { reason: 'unsupported codec' },
    });
  }
  const primary = heifItem(meta, meta.primaryId);
  const { grid } = layout;
  const plan = heifTransformPlan(primary.properties, grid.widthPx, grid.heightPx);
  const scale = downscaleFactor(plan.widthPx, plan.heightPx, longSidePx);
  const chunks = await readTiles(file, meta, layout.tiles, options.signal);
  const stageSize = scaledSize(grid.widthPx, grid.heightPx, scale);
  const high = options.quality === 'high';
  // `high`: tiles are drawn at 1/2 scale or more, then halved to the stage size.
  const halvings = high ? Math.floor(Math.log2(1 / scale)) : 0;
  const stage = new OffscreenCanvas(
    stageSize.widthPx * 2 ** halvings,
    stageSize.heightPx * 2 ** halvings,
  );
  // `high` maps the grid onto the whole stage, so turning it upright does not resample it again.
  const scaleX = high ? stage.width / grid.widthPx : scale;
  const scaleY = high ? stage.height / grid.heightPx : scale;
  let small = stage;
  try {
    const release = await (options.slots ?? HEVC_DECODER_SLOTS).acquire(options.signal);
    try {
      const ctx = context2d(stage);
      ctx.imageSmoothingQuality = 'medium';
      await decodeKeyChunks(
        chunks,
        config,
        (frame, i) => {
          const col = i % grid.columns;
          const row = Math.floor(i / grid.columns);
          const x0 = edge(col, layout.tileWidthPx, scaleX);
          const y0 = edge(row, layout.tileHeightPx, scaleY);
          const w = edge(col + 1, layout.tileWidthPx, scaleX) - x0;
          const h = edge(row + 1, layout.tileHeightPx, scaleY) - y0;
          // Edge tiles extend past the output size; the canvas bounds crop them (grid semantics).
          ctx.drawImage(frame, x0, y0, w, h);
        },
        { signal: options.signal, timeoutMs: options.timeoutMs, Decoder: options.Decoder },
      );
    } finally {
      release();
    }
    small = halve(stage, halvings);
    const srcScale = stageSize.widthPx / grid.widthPx;
    const srcScaleY = high ? stageSize.heightPx / grid.heightPx : srcScale;
    const out = drawOriented(small, plan, srcScale, scale, srcScaleY);
    return out.transferToImageBitmap();
  } finally {
    // Free the backing stores now, also on abort or error.
    stage.width = 0;
    small.width = 0;
  }
}
