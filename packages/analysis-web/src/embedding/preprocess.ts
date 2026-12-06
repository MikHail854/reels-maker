/**
 * Model input preprocessing → NCHW float32, identical to the HF `CLIPImageProcessor` the Python
 * reference uses (reels-media-pipeline §0): PIL-compatible bicubic resize of the shortest edge to
 * `size` (long side truncated), center crop `size`×`size` at `(W − size) // 2`, then
 * `(x / 255 − mean) / std` per channel.
 */
import { resizeBicubic } from './resample';

/** Upright RGBA pixels (row-major, 4 bytes per pixel), e.g. `ImageData`. */
export type RgbaPixels = {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
};

/** Model preprocessing parameters (from the model registry, `spikes/ml/models.json`). */
export type PreprocessConfig = {
  /** Square model input side, px. */
  readonly size: number;
  readonly mean: readonly [number, number, number];
  readonly std: readonly [number, number, number];
};

/** HF `get_resize_output_image_size` for `shortest_edge`: long side = trunc(size · long / short). */
export function shortestEdgeSize(
  widthPx: number,
  heightPx: number,
  size: number,
): { readonly widthPx: number; readonly heightPx: number } {
  return widthPx <= heightPx
    ? { widthPx: size, heightPx: Math.trunc((size * heightPx) / widthPx) }
    : { widthPx: Math.trunc((size * widthPx) / heightPx), heightPx: size };
}

/** Floats per image in the NCHW input. */
export function inputLength(cfg: PreprocessConfig): number {
  return 3 * cfg.size * cfg.size;
}

/**
 * Writes the normalized NCHW planes of `src` into `out` at `offset` ({@link inputLength} floats).
 * `src` must be non-empty.
 */
export function preprocessInto(
  src: RgbaPixels,
  cfg: PreprocessConfig,
  out: Float32Array,
  offset = 0,
): void {
  const s = cfg.size;
  const target = shortestEdgeSize(src.width, src.height, s);
  const r = resizeBicubic(src, target.widthPx, target.heightPx);
  const left = Math.floor((r.width - s) / 2);
  const top = Math.floor((r.height - s) / 2);
  const plane = s * s;
  for (let c = 0; c < 3; c++) {
    const mean = cfg.mean[c] ?? 0;
    const std = cfg.std[c] ?? 1;
    const base = offset + c * plane;
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        const v = r.data[((y + top) * r.width + (x + left)) * 4 + c] ?? 0;
        out[base + y * s + x] = (v / 255 - mean) / std;
      }
    }
  }
}
