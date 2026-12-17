import { describe, expect, it } from 'vitest';

import {
  inputLength,
  preprocessInto,
  type RgbaPixels,
  shortestEdgeSize,
} from '../src/embedding/preprocess';
import { PROBE_HEIGHT_PX, PROBE_NAMES, PROBE_WIDTH_PX, probeImage } from '../src/embedding/probes';
import { resizeBicubic } from '../src/embedding/resample';
import { CLIP_B32_INT8 } from '../src/models';

function solid(width: number, height: number, rgb: readonly [number, number, number]): RgbaPixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([...rgb, 255], i * 4);
  return { data, width, height };
}

const cfg = CLIP_B32_INT8.preprocess;

describe('shortestEdgeSize', () => {
  it.each([
    [256, 192, 298, 224],
    [192, 256, 224, 298],
    [118, 256, 224, 485],
    [224, 224, 224, 224],
  ])('resizes %dx%d to %dx%d like HF (long side truncated)', (w, h, ew, eh) => {
    expect(shortestEdgeSize(w, h, 224)).toEqual({ widthPx: ew, heightPx: eh });
  });
});

describe('resizeBicubic', () => {
  it('keeps a solid colour when downscaling', () => {
    const out = resizeBicubic(solid(50, 40, [10, 200, 90]), 17, 13);

    expect(new Set(out.data)).toEqual(new Set([10, 200, 90, 255]));
  });

  it('returns the input pixels when the size does not change', () => {
    const src = probeImage('stripes');

    const out = resizeBicubic(src, src.width, src.height);

    expect(out.data).toEqual(src.data);
  });
});

describe('preprocessInto', () => {
  it.each([
    [45, 17],
    [17, 45],
    [25, 31],
    [1, 33],
    [33, 1],
    [48, 48],
    [23, 32],
    [32, 23],
    [23, 23],
  ])('matches the full bicubic resize followed by center crop for %dx%d', (width, height) => {
    const src = solid(width, height, [0, 0, 0]);
    for (let i = 0; i < src.data.length; i++) src.data[i] = (i * 73 + (i >> 4)) & 255;
    const size = 23;
    const target = shortestEdgeSize(width, height, size);
    const full = resizeBicubic(src, target.widthPx, target.heightPx);
    const left = Math.floor((full.width - size) / 2);
    const top = Math.floor((full.height - size) / 2);
    const expected = new Float32Array(3 * size * size);
    for (let c = 0; c < 3; c++) {
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const value = full.data[((top + y) * full.width + left + x) * 4 + c]!;
          expected[(c * size + y) * size + x] = (value / 255 - cfg.mean[c]!) / cfg.std[c]!;
        }
      }
    }
    const result = new Float32Array(expected.length);
    preprocessInto(src, { ...cfg, size }, result);
    expect(result).toEqual(expected);
  });

  it('writes (x / 255 − mean) / std per NCHW plane when given a solid image', () => {
    const out = new Float32Array(inputLength(cfg));

    preprocessInto(solid(300, 200, [255, 0, 128]), cfg, out);

    const plane = cfg.size * cfg.size;
    expect(out[0]).toBeCloseTo((1 - cfg.mean[0]) / cfg.std[0], 5);
    expect(out[plane + 123]).toBeCloseTo((0 - cfg.mean[1]) / cfg.std[1], 5);
    expect(out[2 * plane + plane - 1]).toBeCloseTo((128 / 255 - cfg.mean[2]) / cfg.std[2], 5);
  });

  it('center-crops the long side when the image is wider than tall', () => {
    // 448×224: left half black, right half white → resized to 448×224, crop x ∈ [112, 336)
    const src = solid(448, 224, [0, 0, 0]);
    for (let y = 0; y < 224; y++)
      for (let x = 224; x < 448; x++) src.data.set([255, 255, 255], (y * 448 + x) * 4);
    const out = new Float32Array(inputLength(cfg));

    preprocessInto(src, cfg, out);

    expect(out[100]).toBeCloseTo((0 - cfg.mean[0]) / cfg.std[0], 5); // x = 100 → source x 212 (black)
    expect(out[124]).toBeCloseTo((1 - cfg.mean[0]) / cfg.std[0], 5); // x = 124 → source x 236 (white)
  });

  it('writes at the given offset when batching', () => {
    const out = new Float32Array(inputLength(cfg) * 2);

    preprocessInto(solid(224, 224, [255, 255, 255]), cfg, out, inputLength(cfg));

    expect(out[0]).toBe(0);
    expect(out[inputLength(cfg)]).toBeCloseTo((1 - cfg.mean[0]) / cfg.std[0], 5);
  });
});

describe('probeImage', () => {
  it.each(PROBE_NAMES)('builds an opaque %s probe of the self-check size', (name) => {
    const p = probeImage(name);

    expect([p.width, p.height]).toEqual([PROBE_WIDTH_PX, PROBE_HEIGHT_PX]);
    expect(p.data.filter((_, i) => i % 4 === 3).every((a) => a === 255)).toBe(true);
  });

  it('follows the Python formulas at spot pixels', () => {
    // Keep in sync with probe_image() in tools/ml/build_prompts.py.
    const px = (name: (typeof PROBE_NAMES)[number], x: number, y: number): number[] =>
      Array.from(
        probeImage(name).data.subarray(
          (y * PROBE_WIDTH_PX + x) * 4,
          (y * PROBE_WIDTH_PX + x) * 4 + 3,
        ),
      );

    expect(px('gradient', 255, 191)).toEqual([255, 255, 128]);
    expect(px('gradient', 100, 50)).toEqual([100, 66, 128]);
    expect(px('checker', 17, 0)).toEqual([0, 0, 0]);
    expect(px('stripes', 70, 9)).toEqual([40, 80, 230]);
    expect(px('dark', 3, 2)).toEqual([23, 4, 9]);
    expect(px('page', 16, 0)).toEqual([30, 30, 30]);
    expect(px('page', 0, 0)).toEqual([250, 250, 250]);
  });
});
