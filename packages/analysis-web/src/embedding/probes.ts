/**
 * Synthetic probe images of the load-time self-check (validity.ts). Integer-only formulas, kept
 * pixel-identical to `probe_image()` in `tools/ml/build_prompts.py`, which embeds them with the
 * Python reference into `packages/assets/ml/selfcheck.json`. No third-party content.
 */
import type { RgbaPixels } from './preprocess';

/** Probe size (tier-1-like 4:3, exercises the resize + center crop). */
export const PROBE_WIDTH_PX = 256;
/** See {@link PROBE_WIDTH_PX}. */
export const PROBE_HEIGHT_PX = 192;

/** Probe names, in `selfcheck.json` order. */
export const PROBE_NAMES = ['gradient', 'checker', 'stripes', 'dark', 'page'] as const;

/** Probe name. */
export type ProbeName = (typeof PROBE_NAMES)[number];

const STRIPE_PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [230, 40, 40],
  [40, 200, 60],
  [40, 80, 230],
  [240, 220, 40],
  [250, 250, 250],
  [20, 20, 20],
  [200, 60, 200],
  [40, 200, 210],
];

type Rgb = readonly [number, number, number];

const PIXEL: Readonly<Record<ProbeName, (x: number, y: number) => Rgb>> = {
  gradient: (x, y) => [
    Math.floor((x * 255) / (PROBE_WIDTH_PX - 1)),
    Math.floor((y * 255) / (PROBE_HEIGHT_PX - 1)),
    128,
  ],
  checker: (x, y) => {
    const v = (Math.floor(x / 16) + Math.floor(y / 16)) % 2 === 0 ? 255 : 0;
    return [v, v, v];
  },
  stripes: (x) => STRIPE_PALETTE[Math.floor(x / 32) % STRIPE_PALETTE.length] ?? [0, 0, 0],
  dark: (x, y) => [(x * 7 + y * 13) % 24, (x * 7 + y * 13 + 5) % 24, (x * 7 + y * 13 + 10) % 24],
  page: (x, y) => {
    const ink =
      y % 12 < 3 && x >= 16 && x < 240 && (Math.floor(x / 8) + Math.floor(y / 12)) % 5 !== 0;
    const v = ink ? 30 : 250;
    return [v, v, v];
  },
};

/** RGBA pixels of probe `name`. */
export function probeImage(name: ProbeName): RgbaPixels {
  const data = new Uint8ClampedArray(PROBE_WIDTH_PX * PROBE_HEIGHT_PX * 4);
  const pixel = PIXEL[name];
  for (let y = 0; y < PROBE_HEIGHT_PX; y++) {
    for (let x = 0; x < PROBE_WIDTH_PX; x++) {
      const [r, g, b] = pixel(x, y);
      const i = (y * PROBE_WIDTH_PX + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }
  return { data, width: PROBE_WIDTH_PX, height: PROBE_HEIGHT_PX };
}
