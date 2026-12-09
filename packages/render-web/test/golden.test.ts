import {
  IDENTITY_COLOR,
  type Look,
  type Rect,
  type SlideColor,
  type SlideMode,
} from '@trip-pack/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SlideRenderer } from '../src/renderSlide';
import {
  EXPORT_MAX_SIZE,
  EXPORT_MIN_SIZE,
  NEUTRAL,
  countingLutLoader,
  expectMatchesGolden,
  makeSlide,
  readPixels,
  testCardBitmap,
} from './helpers';

/** Golden output size: a small 4:5 preview keeps the PNGs tiny; export uses the same path. */
const SIZE = { widthPx: 216, heightPx: 270 };
/** WB gains only (prd 3.20.6: applied in linear light). */
const GAINS: SlideColor = { ...IDENTITY_COLOR, wbGain: [1.06, 1, 0.94] };
/** Every prd 3.20.6 step at once, near the prd 3.20.3 clamps. */
const ENHANCE: SlideColor = {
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

type Case = {
  readonly name: string;
  readonly source: readonly [number, number];
  readonly mode: SlideMode;
  readonly crop: Rect;
  readonly look: Look;
  readonly color: SlideColor;
};

const LANDSCAPE_CROP: Rect = { x: 0.2, y: 0, w: 0.6, h: 1 }; // 400×300 → 240×300 (4:5)

// The NEUTRAL cases use the identity colour: their goldens predate prd 3.20 and still match, which
// is the "identity colour = natural path without normalization" golden check of prd 3.20.6.
const CASES: ReadonlyArray<Case> = [
  // prd 3.8.3: 0.8 < a < 1.5 → crop, full height
  {
    name: 'crop-landscape',
    source: [400, 300],
    mode: 'crop',
    crop: LANDSCAPE_CROP,
    look: 'natural',
    color: NEUTRAL,
  },
  // prd 3.8.2: a ≤ 0.8 → crop, full width (window 0.4·h from top, clamped)
  {
    name: 'crop-portrait',
    source: [300, 600],
    mode: 'crop',
    crop: { x: 0, y: 0.15, w: 1, h: 0.625 },
    look: 'natural',
    color: NEUTRAL,
  },
  // prd 3.8.4–5: a ≥ 1.5 → fit with blurred, darkened background
  {
    name: 'fit-panorama',
    source: [600, 300],
    mode: 'fit',
    crop: { x: 0, y: 0, w: 1, h: 1 },
    look: 'natural',
    color: NEUTRAL,
  },
  // prd 3.20.6: WB gains in linear light
  {
    name: 'gains-natural',
    source: [400, 300],
    mode: 'crop',
    crop: LANDSCAPE_CROP,
    look: 'natural',
    color: GAINS,
  },
  // prd 3.8.7: each look LUT after normalization
  {
    name: 'look-warm',
    source: [400, 300],
    mode: 'crop',
    crop: LANDSCAPE_CROP,
    look: 'warm',
    color: GAINS,
  },
  {
    name: 'look-cinematic',
    source: [400, 300],
    mode: 'crop',
    crop: LANDSCAPE_CROP,
    look: 'cinematic',
    color: GAINS,
  },
  {
    name: 'look-film',
    source: [400, 300],
    mode: 'crop',
    crop: LANDSCAPE_CROP,
    look: 'film',
    color: GAINS,
  },
  // prd 3.8.5: a source taller than the output (user fit override) is scaled to the output height
  {
    name: 'fit-tall',
    source: [300, 600],
    mode: 'fit',
    crop: { x: 0, y: 0, w: 1, h: 1 },
    look: 'natural',
    color: NEUTRAL,
  },
  // prd 3.20.6: levels, gamma, local tone (luma base), contrast, vibrance on the test card
  {
    name: 'enhance-crop',
    source: [400, 300],
    mode: 'crop',
    crop: LANDSCAPE_CROP,
    look: 'natural',
    color: ENHANCE,
  },
  // prd 3.20.6: the fit background takes the same colour; then the look LUT
  {
    name: 'enhance-fit-film',
    source: [600, 300],
    mode: 'fit',
    crop: { x: 0, y: 0, w: 1, h: 1 },
    look: 'film',
    color: ENHANCE,
  },
  {
    name: 'fit-look-film',
    source: [600, 300],
    mode: 'fit',
    crop: { x: 0, y: 0, w: 1, h: 1 },
    look: 'film',
    color: GAINS,
  },
];

/**
 * Other slide formats (prd 3.22.3), same small-preview scale as {@link SIZE}: a 1:1 crop of a 4:3
 * landscape and an `original` slide (full-frame crop at the photo's own aspect, prd 3.22.3).
 */
const FORMAT_CASES: ReadonlyArray<Case & { readonly size: { widthPx: number; heightPx: number } }> =
  [
    // prd 3.22.3: 1:1 → crop the centred 300×300 window of 400×300
    {
      name: 'crop-square',
      source: [400, 300],
      mode: 'crop',
      crop: { x: 0.125, y: 0, w: 0.75, h: 1 },
      look: 'natural',
      color: NEUTRAL,
      size: { widthPx: 216, heightPx: 216 },
    },
    // prd 3.22.3: original → full frame, output aspect = source aspect (216×162 for 4:3)
    {
      name: 'original-landscape',
      source: [400, 300],
      mode: 'crop',
      crop: { x: 0, y: 0, w: 1, h: 1 },
      look: 'natural',
      color: NEUTRAL,
      size: { widthPx: 216, heightPx: 162 },
    },
  ];

/** Renderer string of WebGL on this browser (unmasked when the debug extension is exposed). */
function webglRendererName(): string {
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
  if (gl === null) return 'no WebGL2';
  try {
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const name: unknown = gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
    return String(name);
  } finally {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

describe('slide golden images', () => {
  let renderer: SlideRenderer;
  beforeAll(() => {
    renderer = new SlideRenderer({ loadLut: countingLutLoader().load });
  });
  afterAll(() => renderer.dispose());

  it('runs on SwiftShader when golden images are compared', () => {
    const name = webglRendererName();

    expect(
      name,
      `goldens are recorded on SwiftShader (vitest.config.ts launch args); WebGL renderer is "${name}"`,
    ).toContain('SwiftShader');
  });

  it.each(CASES)('matches the $name golden image when rendered', async (c) => {
    const bitmap = await testCardBitmap(c.source[0], c.source[1]);

    const out = await renderer.renderToBitmap({
      slide: makeSlide(c.mode, c.crop, c.color),
      bitmap,
      look: c.look,
      size: SIZE,
    });
    const image = readPixels(out);
    out.close();

    await expectMatchesGolden(c.name, image);
  });
});

describe('slide golden images in other formats', () => {
  let renderer: SlideRenderer;
  beforeAll(() => {
    renderer = new SlideRenderer({ loadLut: countingLutLoader().load });
  });
  afterAll(() => renderer.dispose());

  it.each(FORMAT_CASES)('matches the $name golden image when rendered', async (c) => {
    const bitmap = await testCardBitmap(c.source[0], c.source[1]);

    const out = await renderer.renderToBitmap({
      slide: makeSlide(c.mode, c.crop, c.color),
      bitmap,
      look: c.look,
      size: c.size,
    });
    const image = readPixels(out);
    out.close();

    await expectMatchesGolden(c.name, image);
  });
});

describe('slide golden images at export size', () => {
  let renderer: SlideRenderer;
  beforeAll(() => {
    renderer = new SlideRenderer({ loadLut: countingLutLoader().load });
  });
  afterAll(() => renderer.dispose());

  // prd 3.17.1 / 3.8.5: both ends of the export size range take the reduced-resolution blur path
  // (σ 40 → 10 px at 1080, σ 80 → 10 px at 2160; both blur a 270 px wide texture), so they match
  // the same golden after downscaling
  it.each([
    ['1080×1350', EXPORT_MIN_SIZE],
    ['2160×2700', EXPORT_MAX_SIZE],
  ])(
    'matches the fit-panorama-export golden when rendered at %s and downscaled',
    async (_, size) => {
      const bitmap = await testCardBitmap(600, 300);

      const big = await renderer.renderToBitmap({
        slide: makeSlide('fit'),
        bitmap,
        look: 'natural',
        size,
      });
      const small = await createImageBitmap(big, {
        resizeWidth: SIZE.widthPx,
        resizeHeight: SIZE.heightPx,
        resizeQuality: 'high',
      });
      big.close();
      const image = readPixels(small);
      small.close();

      await expectMatchesGolden('fit-panorama-export', image);
    },
  );
});
