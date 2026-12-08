import { IDENTITY_COLOR, type SlideColor } from '@trip-pack/core';
import pixelmatch from 'pixelmatch';
import { afterEach, describe, expect, it } from 'vitest';

import {
  type RenderSlideRequest,
  SlideRenderer,
  type SlideRendererOptions,
} from '../src/renderSlide';
import {
  enhancePixel,
  expectedFlat,
  flatBase,
  isSkin,
  localTone,
  preTone,
  sCurve,
  vibrance,
} from './enhanceReference';
import {
  EXPORT_MIN_SIZE,
  type Rgb,
  canvasWith,
  countingLutLoader,
  expectRgbClose,
  makeBitmap,
  makeSlide,
  pixelAt,
  readPixels,
  testCardBitmap,
} from './helpers';

/** Source and output size: 1:1 so every output pixel samples exactly one source texel. */
const W = 80;
const H = 100;
const SIZE = { widthPx: W, heightPx: H };
const FULL = { x: 0, y: 0, w: 1, h: 1 };

let renderers: SlideRenderer[] = [];

function newRenderer(options: Partial<SlideRendererOptions> = {}): SlideRenderer {
  const renderer = new SlideRenderer({ loadLut: countingLutLoader().load, ...options });
  renderers.push(renderer);
  return renderer;
}

afterEach(() => {
  renderers.forEach((r) => r.dispose());
  renderers = [];
});

async function render(
  renderer: SlideRenderer,
  request: Omit<RenderSlideRequest, 'look'> & Partial<Pick<RenderSlideRequest, 'look'>>,
): Promise<ImageData> {
  const out = await renderer.renderToBitmap({ look: 'natural', ...request });
  try {
    return readPixels(out);
  } finally {
    out.close();
  }
}

/** Grey ramp along x (0 … 255 across the width), the same on every row. */
function greyRamp(x: number): Rgb {
  const v = Math.round((x / (W - 1)) * 255);
  return [v, v, v];
}

/** Muted blue-green along x (outside the skin box), chroma grows with x (sat ≈ 0.04 … 0.39). */
function mutedRamp(x: number): Rgb {
  const t = x / (W - 1);
  return [Math.round(120 - 50 * t), Math.round(125 + 15 * t), Math.round(130 + 40 * t)];
}

/** Renders a 1:1 full-frame crop of the per-pixel source with `color`. */
async function renderSource(
  pixel: (x: number, y: number) => Rgb,
  color: SlideColor,
): Promise<ImageData> {
  return render(newRenderer(), {
    slide: makeSlide('crop', FULL, color),
    bitmap: await makeBitmap(W, H, pixel),
    size: SIZE,
  });
}

/** Max per-channel difference between the render of row `y` and `expected(x)`. */
function maxRowError(image: ImageData, y: number, expected: (x: number) => Rgb): number {
  let max = 0;
  for (let x = 0; x < image.width; x++) {
    const got = pixelAt(image, x, y);
    expected(x).forEach((v, i) => (max = Math.max(max, Math.abs(v - (got[i] ?? 0)))));
  }
  return max;
}

const to8 = (c: readonly number[]): Rgb => c.map((v) => Math.round(v * 255)) as unknown as Rgb;

/** Expected render of a ramp pixel without local tone (base unused). */
const expectedRamp =
  (ramp: (x: number) => Rgb, color: SlideColor) =>
  (x: number): Rgb =>
    to8(enhancePixel(ramp(x), color, 0));

describe('enhance colour (prd 3.20.6)', () => {
  it('reproduces the source pixels within 1 LSB when the colour is the identity', async () => {
    // prd 3.20.6: identity colour → the natural path without normalization (before the LUT)
    const source = (x: number, y: number): Rgb => [
      Math.round((x / (W - 1)) * 255),
      Math.round((y / (H - 1)) * 255),
      (x * 7 + y * 3) % 256,
    ];

    const image = await renderSource(source, IDENTITY_COLOR);

    let max = 0;
    for (let y = 0; y < H; y++)
      max = Math.max(
        max,
        maxRowError(image, y, (x) => source(x, y)),
      );
    expect(max).toBeLessThanOrEqual(1);
  });

  it('stretches levels to (x − black) / (white − black) when black and white are set', async () => {
    // prd 3.20.6 levels; prd 3.20.3 clamps black ≤ 0.08, white ≥ 0.85
    const color: SlideColor = { ...IDENTITY_COLOR, black: 0.08, white: 0.85 };

    const image = await renderSource(greyRamp, color);

    expect(maxRowError(image, 50, expectedRamp(greyRamp, color))).toBeLessThanOrEqual(1);
    expectRgbClose(pixelAt(image, 0, 50), [0, 0, 0], 0);
    expectRgbClose(pixelAt(image, W - 1, 50), [255, 255, 255], 0);
  });

  it('brightens mid-tones as x^gamma when gamma is below 1', async () => {
    // prd 3.20.6 gamma (prd 3.20.3: gamma ∈ [0.7, 1.4], < 1 brightens)
    const color: SlideColor = { ...IDENTITY_COLOR, gamma: 0.7 };

    const image = await renderSource(greyRamp, color);

    expect(maxRowError(image, 50, expectedRamp(greyRamp, color))).toBeLessThanOrEqual(1);
    const mid = pixelAt(image, Math.round((W - 1) / 2), 50);
    expect(mid[0]).toBeGreaterThan(128 + 20);
  });

  it('steepens the ramp around the pivot and keeps 0 and 1 fixed when contrast is set', async () => {
    // prd 3.20.6: mix(x, S(x), contrast), S = logistic slope 6 at pivot, normalized 0→0, 1→1
    const color: SlideColor = { ...IDENTITY_COLOR, contrast: 0.35, pivot: 0.4 };

    const image = await renderSource(greyRamp, color);

    expect(maxRowError(image, 50, expectedRamp(greyRamp, color))).toBeLessThanOrEqual(1);
    expectRgbClose(pixelAt(image, 0, 50), [0, 0, 0], 0);
    expectRgbClose(pixelAt(image, W - 1, 50), [255, 255, 255], 0);
    const below = pixelAt(image, Math.round(0.2 * (W - 1)), 50)[0];
    const above = pixelAt(image, Math.round(0.7 * (W - 1)), 50)[0];
    expect(below).toBeLessThan(Math.round(0.2 * 255));
    expect(above).toBeGreaterThan(Math.round(0.7 * 255));
  });

  it('boosts chroma of muted colours by vibrance · (1 − sat) when vibrance is set', async () => {
    // prd 3.20.6: c' = Y + (c − Y)(1 + vibrance·(1 − sat)·skin)
    const color: SlideColor = { ...IDENTITY_COLOR, vibrance: 0.3 };

    const image = await renderSource(mutedRamp, color);

    expect(maxRowError(image, 50, expectedRamp(mutedRamp, color))).toBeLessThanOrEqual(1);
    const [r, , b] = pixelAt(image, W - 1, 50);
    const [r0, , b0] = mutedRamp(W - 1);
    expect(b - r).toBeGreaterThan(b0 - r0 + 10);
  });

  it('gives skin tones 0.3 of the vibrance boost when the colour is in the YCbCr skin box', async () => {
    // prd 3.20.6: skin = 0.3 for Cb ∈ [77, 127], Cr ∈ [133, 173]
    const skin: Rgb = [200, 150, 125];
    const color: SlideColor = { ...IDENTITY_COLOR, vibrance: 0.3 };
    expect(isSkin([skin[0] / 255, skin[1] / 255, skin[2] / 255])).toBe(true);

    const image = await renderSource(() => skin, color);

    const got = pixelAt(image, 40, 50);
    expectRgbClose(got, expectedFlat(skin, color), 1);
    // the full (non-skin) boost would move red by ≥ 3 LSB more: the protection is measurable
    const y = 0.2126 * skin[0] + 0.7152 * skin[1] + 0.0722 * skin[2];
    const sat = (skin[0] - skin[2]) / 255;
    const fullBoostRed = y + (skin[0] - y) * (1 + 0.3 * (1 - sat));
    expect(fullBoostRed - got[0]).toBeGreaterThanOrEqual(3);
  });

  it('brightens dark areas only when shadows is set', async () => {
    // prd 3.20.6: Y' = Y·2^(1.5·shadows·(1 − smoothstep(0, 0.5, B))), B = blurred luma
    const dark: Rgb = [40, 40, 40];
    const bright: Rgb = [220, 220, 220];
    const color: SlideColor = { ...IDENTITY_COLOR, shadows: 0.5 };

    const image = await renderSource((x) => (x < W / 2 ? dark : bright), color);

    const expectedDark = expectedFlat(dark, color);
    expect(expectedDark[0]).toBeGreaterThan(dark[0] + 15);
    expectRgbClose(pixelAt(image, 8, 50), expectedDark, 2);
    expectRgbClose(pixelAt(image, W - 8, 50), bright, 1);
  });

  it('darkens bright areas only when highlights is set', async () => {
    // prd 3.20.6: Y' = Y·2^(−highlights·smoothstep(0.5, 1, B))
    const dark: Rgb = [40, 40, 40];
    const bright: Rgb = [240, 240, 240];
    const color: SlideColor = { ...IDENTITY_COLOR, highlights: 0.5 };

    const image = await renderSource((x) => (x < W / 2 ? dark : bright), color);

    const expectedBright = expectedFlat(bright, color);
    expect(expectedBright[0]).toBeLessThan(bright[0] - 20);
    expectRgbClose(pixelAt(image, W - 8, 50), expectedBright, 2);
    expectRgbClose(pixelAt(image, 8, 50), dark, 1);
  });

  it('decides shadows from the blurred neighbourhood, not the pixel itself, when a small dark detail sits on a bright area', async () => {
    // prd 3.20.6: B = luma of the image blurred (σ = 2 % of the long side), so a 2 px dark line
    // inside a bright area is lifted far less than a large dark area
    const color: SlideColor = { ...IDENTITY_COLOR, shadows: 0.5 };
    const dark: Rgb = [40, 40, 40];

    const image = await renderSource(
      (x) => (x < 20 ? dark : x === 59 || x === 60 ? dark : [230, 230, 230]),
      color,
    );

    const area = pixelAt(image, 8, 50)[0];
    const line = pixelAt(image, 60, 50)[0];
    expect(area - dark[0]).toBeGreaterThan(15);
    expect(line - dark[0]).toBeLessThan((area - dark[0]) / 2);
  });

  it('applies the same colour to the fit background and darkens it by 30 %', async () => {
    // prd 3.20.6: the fit background (prd 3.8.5) uses the same colour
    const grey: Rgb = [100, 110, 120];
    const color: SlideColor = {
      ...IDENTITY_COLOR,
      wbGain: [1.1, 1, 0.9],
      black: 0.05,
      gamma: 0.8,
      contrast: 0.2,
      vibrance: 0.2,
    };

    const image = await render(newRenderer(), {
      slide: makeSlide('fit', FULL, color),
      bitmap: await makeBitmap(200, 100, () => grey),
      size: SIZE,
    });

    const expected = expectedFlat(grey, color);
    expectRgbClose(pixelAt(image, 40, 50), expected, 1); // foreground
    expectRgbClose(
      pixelAt(image, 40, 5), // background
      expected.map((v) => Math.round(v * 0.7)) as unknown as Rgb,
      2,
    );
  });

  it('renders the same pixels with and without the luma base pass when shadows and highlights are 0', async () => {
    // prd 3.20.6: the base pass is skipped when shadows = highlights = 0; a negligible shadows
    // value forces it, and the output must not change
    const color: SlideColor = { ...IDENTITY_COLOR, gamma: 0.85, contrast: 0.2, vibrance: 0.2 };
    const draws: number[] = [];
    const canvasCountingDraws = (): OffscreenCanvas => {
      const slot = draws.push(0) - 1;
      return canvasWith((gl) => {
        const draw = gl.drawArrays.bind(gl);
        gl.drawArrays = (...args) => {
          draws[slot] = (draws[slot] ?? 0) + 1;
          draw(...args);
        };
      });
    };
    const renderOnce = async (c: SlideColor): Promise<ImageData> =>
      render(newRenderer({ createCanvas: canvasCountingDraws }), {
        slide: makeSlide('crop', FULL, c),
        bitmap: await testCardBitmap(W, H),
        size: SIZE,
      });

    const skipped = await renderOnce(color);
    const withBase = await renderOnce({ ...color, shadows: 1e-6 });

    expect(draws).toEqual([1, 4]); // compose only vs base + blur H + blur V + compose
    const diff = skipped.data.reduce(
      (m, v, i) => Math.max(m, Math.abs(v - (withBase.data[i] ?? 0))),
      0,
    );
    expect(diff).toBeLessThanOrEqual(1);
  });

  it('renders the same enhanced picture at preview and export size when only the size differs', async () => {
    // prd 3.20.6: one shader for preview, viewer and export; the base is normalized to the frame
    const renderer = newRenderer();
    const color: SlideColor = {
      wbGain: [1.08, 1, 0.92],
      black: 0.05,
      white: 0.9,
      gamma: 0.8,
      shadows: 0.5,
      highlights: 0.5,
      contrast: 0.3,
      pivot: 0.45,
      vibrance: 0.3,
    };
    const small = { widthPx: 216, heightPx: 270 };
    const request = async (size: typeof small): Promise<RenderSlideRequest> => ({
      slide: makeSlide('fit', FULL, color),
      bitmap: await testCardBitmap(600, 300),
      look: 'film',
      size,
    });
    const preview = await render(renderer, await request(small));

    const big = await renderer.renderToBitmap(await request(EXPORT_MIN_SIZE));
    const scaled = await createImageBitmap(big, {
      resizeWidth: small.widthPx,
      resizeHeight: small.heightPx,
      resizeQuality: 'high',
    });
    big.close();
    const exportPixels = readPixels(scaled);
    scaled.close();

    const diff = pixelmatch(preview.data, exportPixels.data, null, small.widthPx, small.heightPx, {
      threshold: 0.1,
    });
    expect(diff).toBeLessThan(small.widthPx * small.heightPx * 0.02);
    let sum = 0;
    for (let i = 0; i < preview.data.length; i += 4) {
      for (let ch = 0; ch < 3; ch++) {
        sum += Math.abs((preview.data[i + ch] ?? 0) - (exportPixels.data[i + ch] ?? 0));
      }
    }
    expect(sum / ((preview.data.length / 4) * 3)).toBeLessThanOrEqual(1.5); // mean abs, LSB
  });

  it('applies every step in the prd order when all parameters are set at once', async () => {
    // prd 3.20.6 order: WB → levels → gamma → local tone → contrast → vibrance → clamp
    const color: SlideColor = {
      wbGain: [1.1, 1, 0.88],
      black: 0.06,
      white: 0.88,
      gamma: 0.8,
      shadows: 0.5,
      highlights: 0.4,
      contrast: 0.35,
      pivot: 0.4,
      vibrance: 0.3,
    };
    const flat: Rgb = [70, 60, 50];
    // the same steps with local tone moved after contrast and vibrance: the test must tell them apart
    const swapped = (rgb: Rgb): Rgb => {
      let c = preTone([rgb[0] / 255, rgb[1] / 255, rgb[2] / 255], color);
      c = c.map((v) => v + (sCurve(v, color.pivot) - v) * color.contrast) as unknown as typeof c;
      c = localTone(vibrance(c, color.vibrance), color, flatBase(rgb, color));
      return to8(c.map((v) => Math.min(1, Math.max(0, v))));
    };
    const ramp = (x: number): Rgb => {
      const t = x / (W - 1);
      return [Math.round(40 + 200 * t), Math.round(30 + 190 * t), Math.round(60 + 150 * t)];
    };

    const flatImage = await renderSource(() => flat, color);
    const rampImage = await renderSource(ramp, color);

    const expected = expectedFlat(flat, color);
    expect(
      Math.max(...expected.map((v, i) => Math.abs(v - (swapped(flat)[i] ?? 0)))),
    ).toBeGreaterThanOrEqual(3);
    expectRgbClose(pixelAt(flatImage, 40, 50), expected, 1);
    // ramp: local tone reads the blurred base, ≈ the pixel's own pre-toned luma on a smooth ramp
    // (edges excluded, where the blur sees the clamp-to-edge border)
    let max = 0;
    for (let x = 4; x < W - 4; x++) {
      const want = to8(enhancePixel(ramp(x), color, flatBase(ramp(x), color)));
      const got = pixelAt(rampImage, x, 50);
      want.forEach((v, i) => (max = Math.max(max, Math.abs(v - (got[i] ?? 0)))));
    }
    expect(max).toBeLessThanOrEqual(1);
  });
});

describe('SlideRenderer.renderAdjusted', () => {
  it('renders the whole frame with the colour, like a full-frame crop slide, when called', async () => {
    // prd 3.20.7: the slide viewer shows the full frame with the enhanced colour, same renderer
    const renderer = newRenderer();
    const color: SlideColor = { ...IDENTITY_COLOR, gamma: 0.8, shadows: 0.3, vibrance: 0.2 };
    const size = { widthPx: 120, heightPx: 60 };

    const adjusted = await renderer.renderAdjusted({
      bitmap: await testCardBitmap(240, 120),
      color,
      look: 'warm',
      size,
    });
    const adjustedPixels = readPixels(adjusted);
    adjusted.close();
    const slide = await render(renderer, {
      slide: makeSlide('crop', FULL, color),
      bitmap: await testCardBitmap(240, 120),
      look: 'warm',
      size,
    });

    expect([adjustedPixels.width, adjustedPixels.height]).toEqual([120, 60]);
    expect(Array.from(adjustedPixels.data)).toEqual(Array.from(slide.data));
  });

  it('closes the input bitmap when the render settles', async () => {
    const renderer = newRenderer();
    const bitmap = await testCardBitmap(40, 30);

    (
      await renderer.renderAdjusted({
        bitmap,
        color: IDENTITY_COLOR,
        look: 'natural',
        size: { widthPx: 40, heightPx: 30 },
      })
    ).close();

    expect(bitmap.width).toBe(0);
  });

  it('rejects with E_CANCELLED when the signal is already aborted', async () => {
    const renderer = newRenderer();
    const controller = new AbortController();
    controller.abort();

    const error = await renderer
      .renderAdjusted({
        bitmap: await testCardBitmap(40, 30),
        color: IDENTITY_COLOR,
        look: 'natural',
        size: { widthPx: 40, heightPx: 30 },
        signal: controller.signal,
      })
      .then(
        () => null,
        (e: unknown) => e,
      );

    expect(error).toMatchObject({ code: 'E_CANCELLED' });
  });
});
