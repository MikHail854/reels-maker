import { IDENTITY_COLOR, type Look, LOOK_PRESETS, LUT_SIZE, type LutId } from '@trip-pack/core';
import pixelmatch from 'pixelmatch';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { JPEG_QUALITY } from '../src/constants';
import { type CubeLut, parseCube } from '../src/gl/cubeParser';
import {
  type RenderSlideRequest,
  SlideRenderer,
  type SlideRendererOptions,
  exportSizeFor,
  previewSizeFor,
  requiredSourceSizePx,
} from '../src/renderSlide';
import {
  EXPORT_MAX_SIZE,
  EXPORT_MIN_SIZE,
  JPEG_MARKER,
  type Rgb,
  canvasWith,
  countingLutLoader,
  expectRgbClose,
  flatBitmap,
  identityCube,
  jpegSegments,
  makeSlide,
  pixelAt,
  quadrantBitmap,
  readBlobPixels,
  readLutText,
  readPixels,
  rejection,
  testCardBitmap,
} from './helpers';
import { enhancePixel } from './enhanceReference';

const PREVIEW = { widthPx: 80, heightPx: 100 };
const SMALL = { widthPx: 216, heightPx: 270 };
const RED: Rgb = [255, 0, 0];
const GREEN: Rgb = [0, 255, 0];
const BLUE: Rgb = [0, 0, 255];
const WHITE: Rgb = [255, 255, 255];

let renderers: SlideRenderer[] = [];

function newRenderer(options: Partial<SlideRendererOptions> = {}): SlideRenderer {
  const renderer = new SlideRenderer({ loadLut: countingLutLoader().load, ...options });
  renderers.push(renderer);
  return renderer;
}

afterEach(() => {
  renderers.forEach((r) => r.dispose());
  renderers = [];
  vi.restoreAllMocks();
});

type GlMethod = 'texImage2D' | 'texImage3D' | 'drawArrays';

/** Runs `before` right before call number `afterCalls + 1` of `method` on `context`. */
function beforeCall(
  context: WebGL2RenderingContext,
  method: GlMethod,
  afterCalls: number,
  before: () => void,
): void {
  const original = context[method].bind(context) as (...args: unknown[]) => void;
  let calls = 0;
  Object.defineProperty(context, method, {
    configurable: true,
    value: (...args: unknown[]) => {
      if (calls++ === afterCalls) before();
      original(...args);
    },
  });
}

/**
 * Canvas whose WebGL2 context is lost inside call number `afterCalls + 1` of `method`, i.e. in the
 * middle of a render (upload / LUT upload / draw) rather than before it starts.
 */
function losingCanvas(method: GlMethod, afterCalls: number): OffscreenCanvas {
  return canvasWith((context) =>
    beforeCall(context, method, afterCalls, () => {
      context.getExtension('WEBGL_lose_context')?.loseContext();
    }),
  );
}

/**
 * Canvas whose WebGL2 context reports `OUT_OF_MEMORY` from the first `getError` after call number
 * `afterCalls + 1` of `method`; `onContext` sees the context (e.g. to observe deletions).
 */
function outOfMemoryCanvas(
  method: GlMethod,
  afterCalls: number,
  onContext: (context: WebGL2RenderingContext) => void = () => undefined,
): OffscreenCanvas {
  return canvasWith((context) => {
    let armed = false;
    beforeCall(context, method, afterCalls, () => {
      armed = true;
    });
    const getError = context.getError.bind(context);
    Object.defineProperty(context, 'getError', {
      configurable: true,
      value: () => {
        const real = getError();
        if (!armed) return real;
        armed = false;
        return context.OUT_OF_MEMORY;
      },
    });
    onContext(context);
  });
}

/** Records the textures passed to `deleteTexture` on `context`. */
function recordDeletedTextures(context: WebGL2RenderingContext): WebGLTexture[] {
  const deleted: WebGLTexture[] = [];
  const original = context.deleteTexture.bind(context);
  Object.defineProperty(context, 'deleteTexture', {
    configurable: true,
    value: (texture: WebGLTexture | null) => {
      if (texture !== null) deleted.push(texture);
      original(texture);
    },
  });
  return deleted;
}

async function renderPixels(
  renderer: SlideRenderer,
  request: RenderSlideRequest,
): Promise<ImageData> {
  const out = await renderer.renderToBitmap(request);
  try {
    return readPixels(out);
  } finally {
    out.close();
  }
}

/** Renders a crop slide with window `w × 1` of a 100×100 source at {@link PREVIEW} (4:5). */
async function renderCropWindow(renderer: SlideRenderer, w: number): Promise<void> {
  const out = await renderer.renderToBitmap({
    slide: makeSlide('crop', { x: 0, y: 0, w, h: 1 }),
    bitmap: await flatBitmap(100, 100, [1, 2, 3]),
    look: 'natural',
    size: PREVIEW,
  });
  out.close();
}

/** CPU trilinear lookup of a LUT at lattice coordinates (reference for the shader). */
function lutLookup(lut: CubeLut, c: readonly number[]): number[] {
  const n = lut.size;
  const idx = c.map((v) => v * (n - 1));
  const i0 = idx.map((v) => Math.min(n - 2, Math.floor(v)));
  const f = idx.map((v, k) => v - (i0[k] ?? 0));
  const out = [0, 0, 0];
  for (let corner = 0; corner < 8; corner++) {
    const o = [corner & 1, (corner >> 1) & 1, (corner >> 2) & 1];
    const w = o.reduce((acc, bit, k) => acc * (bit === 1 ? (f[k] ?? 0) : 1 - (f[k] ?? 0)), 1);
    const [r, g, b] = o.map((bit, k) => (i0[k] ?? 0) + bit);
    const row = ((b ?? 0) * n * n + (g ?? 0) * n + (r ?? 0)) * 3;
    for (let ch = 0; ch < 3; ch++) out[ch] = (out[ch] ?? 0) + w * (lut.data[row + ch] ?? 0);
  }
  return out;
}

describe('SlideRenderer framing', () => {
  it('maps the slide crop rect onto the whole output, upright, when mode is crop', async () => {
    // prd 3.8.2–3: the renderer executes the crop window stored in the Slide
    const renderer = newRenderer();
    const slide = makeSlide('crop', { x: 0, y: 0, w: 0.8, h: 1 });

    const image = await renderPixels(renderer, {
      slide,
      bitmap: await quadrantBitmap(200, 200),
      look: 'natural',
      size: PREVIEW,
    });

    // source x = 160·u → the red/green border is at output x = 50
    expectRgbClose(pixelAt(image, 20, 20), RED, 1);
    expectRgbClose(pixelAt(image, 70, 20), GREEN, 1);
    expectRgbClose(pixelAt(image, 20, 80), BLUE, 1);
    expectRgbClose(pixelAt(image, 70, 80), WHITE, 1);
  });

  it('shifts the visible window when the crop rect is offset', async () => {
    const renderer = newRenderer();
    const slide = makeSlide('crop', { x: 0.2, y: 0, w: 0.8, h: 1 });

    const image = await renderPixels(renderer, {
      slide,
      bitmap: await quadrantBitmap(200, 200),
      look: 'natural',
      size: PREVIEW,
    });

    // source x = 40 + 160·u → the border moves to output x = 30
    expectRgbClose(pixelAt(image, 10, 20), RED, 1);
    expectRgbClose(pixelAt(image, 40, 20), GREEN, 1);
  });

  it('scales the whole image to the output width over a blurred background darkened by 30 % when mode is fit', async () => {
    // prd 3.8.5: fit = image scaled to output width, centered; background darkened by 30 %
    const renderer = newRenderer();

    const image = await renderPixels(renderer, {
      slide: makeSlide('fit'),
      bitmap: await flatBitmap(300, 100, [128, 128, 128]),
      look: 'natural',
      size: SMALL,
    });

    // image band: 216 / 3 = 72 px tall, rows 99..170
    expectRgbClose(pixelAt(image, 108, 135), [128, 128, 128], 1);
    expectRgbClose(pixelAt(image, 108, 101), [128, 128, 128], 1);
    expectRgbClose(pixelAt(image, 108, 168), [128, 128, 128], 1);
    expectRgbClose(pixelAt(image, 108, 96), [90, 90, 90], 1); // 128 · 0.7
    expectRgbClose(pixelAt(image, 0, 0), [90, 90, 90], 1);
    expectRgbClose(pixelAt(image, 215, 269), [90, 90, 90], 1);
  });

  it('blurs the fit background when the source has hard edges', async () => {
    // prd 3.8.5: background = cover-scaled, Gaussian-blurred copy
    const renderer = newRenderer();

    const image = await renderPixels(renderer, {
      slide: makeSlide('fit'),
      bitmap: await quadrantBitmap(400, 200),
      look: 'natural',
      size: SMALL,
    });

    // The cover window shows the red|green border at x = 108; sharp it would be pure red/green.
    const [r, g] = pixelAt(image, 108, 20);
    expect(r).toBeGreaterThan(40);
    expect(g).toBeGreaterThan(40);
    expectRgbClose(pixelAt(image, 2, 20), [Math.round(255 * 0.7), 0, 0], 3);
  });
});

describe('SlideRenderer colour', () => {
  it('applies WB gains in linear light when the look is natural', async () => {
    // prd 3.20.6: sRGB → linear, WB gains, → sRGB
    const renderer = newRenderer();
    const slide = makeSlide(
      'crop',
      { x: 0, y: 0, w: 0.8, h: 1 },
      { ...IDENTITY_COLOR, wbGain: [1.08, 1, 0.92] },
    );

    const image = await renderPixels(renderer, {
      slide,
      bitmap: await flatBitmap(100, 100, [128, 128, 128]),
      look: 'natural',
      size: PREVIEW,
    });

    // 128 → 0.2159 linear; ·1.08 → 0.2331 → 133; ·0.92 → 0.1986 → 123
    expectRgbClose(pixelAt(image, 40, 50), [133, 128, 123], 1);
  });

  it('clamps gained colours to 1 when they overflow', async () => {
    const renderer = newRenderer();
    const slide = makeSlide(
      'crop',
      { x: 0, y: 0, w: 0.8, h: 1 },
      { ...IDENTITY_COLOR, wbGain: [1.15, 1.15, 1.15] },
    );

    const image = await renderPixels(renderer, {
      slide,
      bitmap: await flatBitmap(100, 100, [250, 250, 250]),
      look: 'natural',
      size: PREVIEW,
    });

    expectRgbClose(pixelAt(image, 40, 50), WHITE, 0);
  });

  it('reproduces the input exactly when the LUT is an identity (half-texel sampling)', async () => {
    // prd 3.8.7: LUT sampled at (c·(N−1)+0.5)/N
    const renderer = newRenderer({ loadLut: () => Promise.resolve(identityCube(LUT_SIZE)) });
    const slide = makeSlide('crop', { x: 0, y: 0, w: 0.8, h: 1 });
    const natural = await renderPixels(renderer, {
      slide,
      bitmap: await testCardBitmap(200, 200),
      look: 'natural',
      size: PREVIEW,
    });

    const warm = await renderPixels(renderer, {
      slide,
      bitmap: await testCardBitmap(200, 200),
      look: 'warm',
      size: PREVIEW,
    });

    const maxDiff = natural.data.reduce(
      (m, v, i) => Math.max(m, Math.abs(v - (warm.data[i] ?? 0))),
      0,
    );
    expect(maxDiff).toBeLessThanOrEqual(1);
  });

  it.each<Look>(['warm', 'cinematic', 'film'])(
    'mixes the %s LUT with the normalized colour by the preset intensity',
    async (look) => {
      // prd 3.8.7: mix(c, lut(c), intensity) after the prd 3.20.6 colour (WB in linear light)
      const preset = LOOK_PRESETS[look];
      const lut = parseCube(await readLutText(preset.lutId ?? 'warm'));
      const renderer = newRenderer();
      const color = { ...IDENTITY_COLOR, wbGain: [1.04, 1, 0.96] as const };
      const slide = makeSlide('crop', { x: 0, y: 0, w: 0.8, h: 1 }, color);

      const image = await renderPixels(renderer, {
        slide,
        bitmap: await flatBitmap(100, 100, [77, 128, 179]),
        look,
        size: PREVIEW,
      });

      const normalized = [...enhancePixel([77, 128, 179], color, 0)];
      const graded = lutLookup(lut, normalized);
      const expected = normalized.map((v, i) =>
        Math.round((v + ((graded[i] ?? 0) - v) * preset.intensity) * 255),
      ) as unknown as Rgb;
      expectRgbClose(pixelAt(image, 40, 50), expected, 2);
    },
  );

  it('loads no LUT when the look is natural', async () => {
    // prd 3.8.7: natural = normalization only
    const loader = countingLutLoader();
    const renderer = newRenderer({ loadLut: loader.load });

    await renderPixels(renderer, {
      slide: makeSlide('fit'),
      bitmap: await flatBitmap(50, 50, [10, 20, 30]),
      look: 'natural',
      size: PREVIEW,
    });

    expect(loader.calls).toEqual([]);
  });

  it('loads only the chosen LUT once and reuses it when rendering several slides', async () => {
    const loader = countingLutLoader();
    const renderer = newRenderer({ loadLut: loader.load });
    const request = async (): Promise<RenderSlideRequest> => ({
      slide: makeSlide('fit'),
      bitmap: await flatBitmap(50, 50, [10, 20, 30]),
      look: 'film',
      size: PREVIEW,
    });

    await Promise.all([
      renderPixels(renderer, await request()),
      renderPixels(renderer, await request()),
      renderPixels(renderer, await request()),
    ]);

    expect(loader.calls).toEqual(['film']);
  });
});

describe('SlideRenderer outputs', () => {
  // prd 3.17.1: JPEG 1080×1350 … 2160×2700, all metadata stripped
  it.each([
    ['1080×1350', EXPORT_MIN_SIZE],
    ['2160×2700', EXPORT_MAX_SIZE],
  ])('encodes a %s JPEG without metadata when rendering that export size', async (_, size) => {
    const renderer = newRenderer();

    const blob = await renderer.renderToJpeg({
      slide: makeSlide('fit'),
      bitmap: await testCardBitmap(600, 300),
      look: 'warm',
      size,
    });

    expect(blob.type).toBe('image/jpeg');
    expect(await jpegSegments(blob, JPEG_MARKER.SOS)).toHaveLength(1); // the header walk completed
    expect(await jpegSegments(blob, JPEG_MARKER.APP1)).toEqual([]); // APP1 = EXIF / XMP
    const decoded = await readBlobPixels(blob);
    expect([decoded.width, decoded.height]).toEqual([size.widthPx, size.heightPx]);
  });

  it('defines the export JPEG quality as 0.95', () => {
    // prd 3.17.1: JPEG q 0.95 (was 0.90 in prd 3.12.1)
    expect(JPEG_QUALITY).toBe(0.95);
  });

  it('encodes with quality 0.95 when rendering a JPEG', async () => {
    // prd 3.17.1: JPEG q 0.95 — the quantization tables (DQT) depend only on the quality
    const renderer = newRenderer();
    const reference = async (quality: number): Promise<Uint8Array[]> => {
      const canvas = new OffscreenCanvas(SMALL.widthPx, SMALL.heightPx);
      canvas.getContext('2d')?.fillRect(0, 0, 10, 10);
      return jpegSegments(
        await canvas.convertToBlob({ type: 'image/jpeg', quality }),
        JPEG_MARKER.DQT,
      );
    };

    const blob = await renderer.renderToJpeg({
      slide: makeSlide('fit'),
      bitmap: await testCardBitmap(600, 300),
      look: 'natural',
      size: SMALL,
    });

    const tables = await jpegSegments(blob, JPEG_MARKER.DQT);
    expect(tables.length).toBeGreaterThan(0);
    expect(tables).toEqual(await reference(0.95));
    expect(tables).not.toEqual(await reference(0.9));
  });

  it('renders the same picture at preview and export size when only the size differs', async () => {
    // prd 3.11.1 / 3.12.1: one renderer serves preview and export
    const renderer = newRenderer();
    const request = async (size: typeof SMALL): Promise<RenderSlideRequest> => ({
      slide: makeSlide('fit'),
      bitmap: await testCardBitmap(600, 300),
      look: 'cinematic',
      size,
    });
    const preview = await renderPixels(renderer, await request(SMALL));

    const big = await renderer.renderToBitmap(await request(EXPORT_MIN_SIZE));
    const scaled = await createImageBitmap(big, {
      resizeWidth: SMALL.widthPx,
      resizeHeight: SMALL.heightPx,
      resizeQuality: 'high',
    });
    big.close();
    const exportPixels = readPixels(scaled);
    scaled.close();

    expect(exportPixels.width).toBe(SMALL.widthPx);
    const diff = pixelmatch(preview.data, exportPixels.data, null, SMALL.widthPx, SMALL.heightPx, {
      threshold: 0.1,
    });
    expect(diff).toBeLessThan(SMALL.widthPx * SMALL.heightPx * 0.02);
  });

  it('downscales a source larger than the GPU texture limit instead of failing', async () => {
    const probe = new OffscreenCanvas(1, 1).getContext('webgl2');
    const maxTexture = (probe?.getParameter(probe.MAX_TEXTURE_SIZE) as number | undefined) ?? 0;
    probe?.getExtension('WEBGL_lose_context')?.loseContext();
    const renderer = newRenderer();

    const image = await renderPixels(renderer, {
      slide: makeSlide('fit'),
      bitmap: await flatBitmap(maxTexture + 64, 8, [200, 100, 50]),
      look: 'natural',
      size: PREVIEW,
    });

    // a ≫ 1.5: the image band is sub-pixel, so the centre shows the darkened background (prd 3.8.5)
    expectRgbClose(pixelAt(image, 40, 50), [140, 70, 35], 1);
  });

  it.each([
    { widthPx: 4096, heightPx: 1 },
    { widthPx: 1, heightPx: 4096 },
  ])('renders at exactly $widthPx×$heightPx when the output size is at the limit', async (size) => {
    const renderer = newRenderer();

    const out = await renderer.renderToBitmap({
      slide: makeSlide('fit'),
      bitmap: await testCardBitmap(60, 30),
      look: 'natural',
      size,
    });
    const dims = [out.width, out.height];
    out.close();

    expect(dims).toEqual([size.widthPx, size.heightPx]);
  });
});

describe('SlideRenderer resources and errors', () => {
  it('closes the input bitmap when the render succeeds', async () => {
    const renderer = newRenderer();
    const bitmap = await flatBitmap(20, 20, [1, 2, 3]);

    (
      await renderer.renderToBitmap({
        slide: makeSlide('fit'),
        bitmap,
        look: 'natural',
        size: PREVIEW,
      })
    ).close();

    expect(bitmap.width).toBe(0); // closed
  });

  it('rejects with E_CANCELLED and closes the bitmap when the signal is already aborted', async () => {
    // prd §4: E_CANCELLED
    const renderer = newRenderer();
    const bitmap = await flatBitmap(20, 20, [1, 2, 3]);
    const controller = new AbortController();
    controller.abort();

    const error = await rejection(
      renderer.renderToBitmap({
        slide: makeSlide('fit'),
        bitmap,
        look: 'natural',
        size: PREVIEW,
        signal: controller.signal,
      }),
    );

    expect(error.code).toBe('E_CANCELLED');
    expect(bitmap.width).toBe(0);
  });

  it('rejects with E_CANCELLED and closes the bitmap when aborted while the LUT loads', async () => {
    // prd §4: E_CANCELLED; conventions §4: the input bitmap is closed on every path
    const controller = new AbortController();
    const renderer = newRenderer({
      loadLut: async (id) => {
        controller.abort();
        return readLutText(id);
      },
    });
    const bitmap = await flatBitmap(20, 20, [1, 2, 3]);

    const error = await rejection(
      renderer.renderToBitmap({
        slide: makeSlide('fit'),
        bitmap,
        look: 'warm',
        size: PREVIEW,
        signal: controller.signal,
      }),
    );

    expect(error.code).toBe('E_CANCELLED');
    expect(bitmap.width).toBe(0); // closed
  });

  it.each([
    { widthPx: 0, heightPx: 100 },
    { widthPx: 100, heightPx: 4097 },
    { widthPx: 10.5, heightPx: 100 },
  ])('rejects with E_INTERNAL and closes the bitmap when the output size is %o', async (size) => {
    // prd §4: E_INTERNAL for a programming error (size outside 1..4096 integer px)
    const renderer = newRenderer();
    const bitmap = await flatBitmap(20, 20, [1, 2, 3]);

    const error = await rejection(
      renderer.renderToBitmap({ slide: makeSlide('fit'), bitmap, look: 'natural', size }),
    );

    expect(error.code).toBe('E_INTERNAL');
    expect(bitmap.width).toBe(0);
  });

  it('rejects with E_INTERNAL and retries the download next time when the LUT loader fails', async () => {
    // prd §4: E_INTERNAL
    let calls = 0;
    const renderer = newRenderer({
      loadLut: (id) => {
        calls++;
        return calls === 1 ? Promise.reject(new Error('network')) : readLutText(id);
      },
    });
    const request = async (): Promise<RenderSlideRequest> => ({
      slide: makeSlide('fit'),
      bitmap: await flatBitmap(20, 20, [1, 2, 3]),
      look: 'warm',
      size: PREVIEW,
    });

    const error = await rejection(renderer.renderToBitmap(await request()));
    (await renderer.renderToBitmap(await request())).close();

    expect(error.code).toBe('E_INTERNAL');
    expect(calls).toBe(2);
  });

  it('rejects with E_INTERNAL when the LUT file is malformed', async () => {
    // prd §4: E_INTERNAL
    const renderer = newRenderer({ loadLut: () => Promise.resolve('LUT_3D_SIZE 17\n0 0 0') });

    const error = await rejection(
      renderer.renderToBitmap({
        slide: makeSlide('fit'),
        bitmap: await flatBitmap(20, 20, [1, 2, 3]),
        look: 'cinematic',
        size: PREVIEW,
      }),
    );

    expect(error.code).toBe('E_INTERNAL');
    expect(error.details?.contract).toBe('cube');
  });

  it('rejects with E_UNSUPPORTED_BROWSER when the canvas has no WebGL2', async () => {
    // prd §4: E_UNSUPPORTED_BROWSER (no WebGL2)
    const renderer = newRenderer({
      createCanvas: () => {
        const canvas = new OffscreenCanvas(1, 1);
        canvas.getContext('2d'); // a canvas holds one context type: webgl2 is now unavailable
        return canvas;
      },
    });

    const error = await rejection(
      renderer.renderToBitmap({
        slide: makeSlide('fit'),
        bitmap: await flatBitmap(20, 20, [1, 2, 3]),
        look: 'natural',
        size: PREVIEW,
      }),
    );

    expect(error.code).toBe('E_UNSUPPORTED_BROWSER');
  });

  it('recovers on a new canvas when the WebGL context was lost', async () => {
    const canvases: OffscreenCanvas[] = [];
    const renderer = newRenderer({
      createCanvas: () => {
        const canvas = new OffscreenCanvas(1, 1);
        canvases.push(canvas);
        return canvas;
      },
    });
    const slide = makeSlide('crop', { x: 0, y: 0, w: 0.8, h: 1 });
    await renderPixels(renderer, {
      slide,
      bitmap: await quadrantBitmap(200, 200),
      look: 'natural',
      size: PREVIEW,
    });
    canvases[0]?.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();

    const image = await renderPixels(renderer, {
      slide,
      bitmap: await quadrantBitmap(200, 200),
      look: 'natural',
      size: PREVIEW,
    });

    expect(canvases).toHaveLength(2);
    expectRgbClose(pixelAt(image, 20, 20), RED, 1);
  });

  it('rejects with E_INTERNAL (context lost) when the context is lost again on retry', async () => {
    // prd §4: E_INTERNAL; conventions §3: one retry only
    let created = 0;
    const renderer = newRenderer({
      createCanvas: () => {
        created++;
        const canvas = new OffscreenCanvas(1, 1);
        canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
        return canvas;
      },
    });

    const error = await rejection(
      renderer.renderToBitmap({
        slide: makeSlide('fit'),
        bitmap: await flatBitmap(20, 20, [1, 2, 3]),
        look: 'natural',
        size: PREVIEW,
      }),
    );

    expect(error.code).toBe('E_INTERNAL');
    expect(error.details?.reason).toBe('webgl_context_lost');
    expect(created).toBe(2);
  });

  it.each<{ method: GlMethod; afterCalls: number; look: Look }>([
    { method: 'texImage2D', afterCalls: 0, look: 'natural' }, // source upload
    { method: 'texImage3D', afterCalls: 1, look: 'warm' }, // LUT upload (call 0 = empty LUT)
    { method: 'drawArrays', afterCalls: 0, look: 'natural' }, // draw
  ])(
    'recovers once on a new canvas when the context is lost during $method',
    async ({ method, afterCalls, look }) => {
      // conventions §3: context lost → retry once on a fresh canvas
      const canvases: OffscreenCanvas[] = [];
      const renderer = newRenderer({
        createCanvas: () => {
          const canvas =
            canvases.length === 0 ? losingCanvas(method, afterCalls) : new OffscreenCanvas(1, 1);
          canvases.push(canvas);
          return canvas;
        },
      });

      const image = await renderPixels(renderer, {
        slide: makeSlide('crop', { x: 0, y: 0, w: 0.8, h: 1 }),
        bitmap: await quadrantBitmap(200, 200),
        look,
        size: PREVIEW,
      });

      expect(canvases).toHaveLength(2);
      const [r, g, b] = pixelAt(image, 20, 80);
      expect(b).toBeGreaterThan(r + g); // bottom-left stays blue (graded by the look)
    },
  );

  it('rejects with E_INTERNAL (context lost) when the context is lost during both attempts', async () => {
    // conventions §3: context lost twice → E_INTERNAL reason 'webgl_context_lost'
    let created = 0;
    const renderer = newRenderer({
      createCanvas: () => {
        created++;
        return losingCanvas('texImage2D', 0);
      },
    });
    const bitmap = await flatBitmap(20, 20, [1, 2, 3]);

    const error = await rejection(
      renderer.renderToBitmap({ slide: makeSlide('fit'), bitmap, look: 'natural', size: PREVIEW }),
    );

    expect(error.code).toBe('E_INTERNAL');
    expect(error.details?.reason).toBe('webgl_context_lost');
    expect(created).toBe(2);
    expect(bitmap.width).toBe(0);
  });

  it('skips a queued render and closes its bitmap when its signal aborts before its turn', async () => {
    // conventions §3: cancellation releases resources; a queued request never reaches the GPU
    let releaseWarm: () => void = () => undefined;
    const warmGate = new Promise<void>((resolve) => {
      releaseWarm = resolve;
    });
    const loaded: LutId[] = [];
    const renderer = newRenderer({
      loadLut: async (id) => {
        loaded.push(id);
        if (id === 'warm') await warmGate;
        return readLutText(id);
      },
    });
    const controller = new AbortController();
    const queuedBitmap = await flatBitmap(20, 20, [1, 2, 3]);
    const first = renderer.renderToBitmap({
      slide: makeSlide('fit'),
      bitmap: await flatBitmap(20, 20, [1, 2, 3]),
      look: 'warm',
      size: PREVIEW,
    });
    const queued = renderer.renderToBitmap({
      slide: makeSlide('fit'),
      bitmap: queuedBitmap,
      look: 'film',
      size: PREVIEW,
      signal: controller.signal,
    });

    controller.abort();
    releaseWarm();
    (await first).close();
    const error = await rejection(queued);

    expect(error.code).toBe('E_CANCELLED');
    expect(loaded).toEqual(['warm']);
    expect(queuedBitmap.width).toBe(0);
  });

  it('rejects with E_CANCELLED when the signal aborts during the draw', async () => {
    // prd §4: E_CANCELLED
    const controller = new AbortController();
    const renderer = newRenderer({
      createCanvas: () => {
        controller.abort(); // runs inside the draw step, after the pre-draw abort checks
        return new OffscreenCanvas(1, 1);
      },
    });
    const bitmap = await flatBitmap(20, 20, [1, 2, 3]);

    const error = await rejection(
      renderer.renderToBitmap({
        slide: makeSlide('fit'),
        bitmap,
        look: 'natural',
        size: PREVIEW,
        signal: controller.signal,
      }),
    );

    expect(error.code).toBe('E_CANCELLED');
    expect(bitmap.width).toBe(0);
  });

  it('warns in dev with the item and both aspects when the crop window aspect differs from the output aspect', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const renderer = newRenderer();

    await renderCropWindow(renderer, 1); // square window into a 4:5 output: stretched

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      'render-web: crop window aspect differs from the output aspect',
      { itemId: 'item-1', cropAspect: 1, outputAspect: 0.8 },
    );
  });

  it.each([
    { label: 'matches', w: 0.8 },
    { label: 'is 0.9 % off (inside the 1 % tolerance)', w: 0.8 * 1.009 },
  ])('does not warn when the crop window aspect $label the output aspect', async ({ w }) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const renderer = newRenderer();

    await renderCropWindow(renderer, w);

    expect(warn).not.toHaveBeenCalled();
  });

  it('warns when the crop window aspect is 1.1 % off the output aspect (outside the 1 % tolerance)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const renderer = newRenderer();

    await renderCropWindow(renderer, 0.8 * 1.011);

    expect(warn).toHaveBeenCalledWith(
      'render-web: crop window aspect differs from the output aspect',
      expect.objectContaining({ cropAspect: expect.closeTo(0.8088, 9) as number }),
    );
  });

  it.each([
    ['export', exportSizeFor],
    ['preview', previewSizeFor],
  ] as const)(
    'does not warn when an original slide renders at its %s size with a rounded height',
    async (_, sizeFor) => {
      // prd 3.22.3: original → full-frame crop; H rounding stays inside the 1 % tolerance
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const renderer = newRenderer();
      const slide = makeSlide('crop', { x: 0, y: 0, w: 1, h: 1 });
      const bitmap = await flatBitmap(401, 37, [1, 2, 3]); // 360 / (401 / 37) = 33.2 → 33

      const out = await renderer.renderToBitmap({
        slide,
        bitmap,
        look: 'natural',
        size: sizeFor(slide, { widthPx: 401, heightPx: 37 }, 'original'),
      });
      out.close();

      expect(warn).not.toHaveBeenCalled();
    },
  );

  it('rejects with E_INTERNAL when used after dispose', async () => {
    // prd §4: E_INTERNAL (programming error)
    const renderer = newRenderer();
    renderer.dispose();

    const error = await rejection(
      renderer.renderToBitmap({
        slide: makeSlide('fit'),
        bitmap: await flatBitmap(20, 20, [1, 2, 3]),
        look: 'natural',
        size: PREVIEW,
      }),
    );

    expect(error.code).toBe('E_INTERNAL');
  });
});

describe('SlideRenderer GPU failures and releases', () => {
  it('rejects with E_OUT_OF_MEMORY without retrying and closes the bitmap when GL runs out of memory', async () => {
    // prd §4: GL OUT_OF_MEMORY → E_OUT_OF_MEMORY; only a lost context is retried (conventions §3)
    const createCanvas = vi.fn(() => outOfMemoryCanvas('texImage2D', 0)); // source upload
    const renderer = newRenderer({ createCanvas });
    const bitmap = await flatBitmap(20, 20, [1, 2, 3]);

    const error = await rejection(
      renderer.renderToBitmap({ slide: makeSlide('fit'), bitmap, look: 'natural', size: PREVIEW }),
    );

    expect(error.code).toBe('E_OUT_OF_MEMORY');
    expect(error.details).toMatchObject({ stage: 'upload' });
    expect(createCanvas).toHaveBeenCalledTimes(1);
    expect(bitmap.width).toBe(0); // closed
  });

  it('deletes the LUT texture when its upload fails', async () => {
    // conventions §4: a failed LUT upload is not cached and must not leak its 3D texture
    let lutTexture: WebGLTexture | null = null;
    let deleted: WebGLTexture[] = [];
    const renderer = newRenderer({
      loadLut: () => Promise.resolve(identityCube(LUT_SIZE)),
      createCanvas: () =>
        outOfMemoryCanvas('texImage3D', 1, (context) => {
          deleted = recordDeletedTextures(context);
          // call 0 = the constructor's empty LUT; call 1 = the look LUT, bound at that moment
          beforeCall(context, 'texImage3D', 1, () => {
            lutTexture = context.getParameter(context.TEXTURE_BINDING_3D) as WebGLTexture;
          });
        }),
    });

    const error = await rejection(
      renderer.renderToBitmap({
        slide: makeSlide('crop', { x: 0, y: 0, w: 0.8, h: 1 }),
        bitmap: await flatBitmap(100, 100, [1, 2, 3]),
        look: 'warm',
        size: PREVIEW,
      }),
    );

    expect(error.code).toBe('E_OUT_OF_MEMORY');
    expect(error.details).toMatchObject({ stage: 'lut upload' });
    expect(lutTexture).not.toBeNull();
    expect(deleted).toContain(lutTexture);
  });

  it('releases the context and rejects with E_OUT_OF_MEMORY when the renderer fails while being created', async () => {
    // prd §4: E_OUT_OF_MEMORY; conventions §4: a partially built renderer frees its GL objects
    let context: WebGL2RenderingContext | null = null;
    const renderer = newRenderer({
      createCanvas: () =>
        outOfMemoryCanvas('texImage3D', 0, (created) => {
          context = created; // call 0 = the constructor's empty LUT
        }),
    });
    const bitmap = await flatBitmap(20, 20, [1, 2, 3]);

    const error = await rejection(
      renderer.renderToBitmap({ slide: makeSlide('fit'), bitmap, look: 'natural', size: PREVIEW }),
    );

    expect(error.code).toBe('E_OUT_OF_MEMORY');
    expect((context as WebGL2RenderingContext | null)?.isContextLost()).toBe(true);
    expect(bitmap.width).toBe(0);
  });

  it('closes the temporary downscaled bitmap when the source exceeds the GPU texture limit', async () => {
    // conventions §4: every ImageBitmap is closed
    const probe = new OffscreenCanvas(1, 1).getContext('webgl2');
    const maxTexture = (probe?.getParameter(probe.MAX_TEXTURE_SIZE) as number | undefined) ?? 0;
    probe?.getExtension('WEBGL_lose_context')?.loseContext();
    const renderer = newRenderer();
    const bitmap = await flatBitmap(maxTexture + 64, 8, [200, 100, 50]);
    const original = createImageBitmap as (...args: unknown[]) => Promise<ImageBitmap>;
    const created: ImageBitmap[] = [];
    vi.spyOn(globalThis, 'createImageBitmap').mockImplementation(async (...args: unknown[]) => {
      const result = await original(...args);
      created.push(result);
      return result;
    });

    (
      await renderer.renderToBitmap({
        slide: makeSlide('fit'),
        bitmap,
        look: 'natural',
        size: PREVIEW,
      })
    ).close();

    expect(created).toHaveLength(1); // the downscaled copy
    expect(created[0]?.width).toBe(0); // closed
  });

  it('deletes every render target, the luma base pair included, when the size changes and when disposed', async () => {
    // conventions §4: GL resources freed; prd 3.20.6 adds the luma base pair
    const created: WebGLFramebuffer[] = [];
    const deleted: WebGLFramebuffer[] = [];
    const renderer = newRenderer({
      createCanvas: () =>
        canvasWith((gl) => {
          const create = gl.createFramebuffer.bind(gl);
          const remove = gl.deleteFramebuffer.bind(gl);
          gl.createFramebuffer = () => {
            const fb = create();
            created.push(fb);
            return fb;
          };
          gl.deleteFramebuffer = (fb) => {
            if (fb !== null) deleted.push(fb);
            remove(fb);
          };
        }),
    });
    const color = { ...IDENTITY_COLOR, shadows: 0.3 };
    const renderAt = async (size: typeof SMALL): Promise<void> => {
      await renderPixels(renderer, {
        slide: makeSlide('fit', undefined, color),
        bitmap: await testCardBitmap(600, 300),
        look: 'natural',
        size,
      });
    };

    await renderAt(SMALL);
    await renderAt(EXPORT_MIN_SIZE);
    renderer.dispose();

    expect(created).toHaveLength(8); // (blur pair + base pair) per size
    expect(new Set(deleted)).toEqual(new Set(created));
  });

  it('loses its WebGL context when disposed', async () => {
    const canvases: OffscreenCanvas[] = [];
    const renderer = newRenderer({
      createCanvas: () => {
        const canvas = new OffscreenCanvas(1, 1);
        canvases.push(canvas);
        return canvas;
      },
    });
    await renderPixels(renderer, {
      slide: makeSlide('fit'),
      bitmap: await flatBitmap(20, 20, [1, 2, 3]),
      look: 'natural',
      size: PREVIEW,
    });

    renderer.dispose();

    expect(canvases).toHaveLength(1);
    expect(canvases[0]?.getContext('webgl2')?.isContextLost()).toBe(true);
  });
});

describe('requiredSourceSizePx', () => {
  it('scales the output up by the crop window share when mode is crop', () => {
    // prd 3.17.1: export 1080×1350 (minimum size); crop 0.6 × 1 of the source fills it
    const size = requiredSourceSizePx(
      makeSlide('crop', { x: 0.2, y: 0, w: 0.6, h: 1 }),
      EXPORT_MIN_SIZE,
    );

    expect(size).toEqual({ widthPx: 1800, heightPx: 1350 });
  });

  it('rounds up when the requirement is fractional', () => {
    const size = requiredSourceSizePx(makeSlide('crop', { x: 0, y: 0, w: 0.7, h: 0.9 }), PREVIEW);

    expect(size).toEqual({ widthPx: 115, heightPx: 112 }); // 80 / 0.7 = 114.3, 100 / 0.9 = 111.1
  });

  it('returns the output size as the bounding box when mode is fit', () => {
    // prd 3.8.5: the whole image is contained in the output
    const size = requiredSourceSizePx(makeSlide('fit'), EXPORT_MIN_SIZE);

    expect(size).toEqual({ widthPx: 1080, heightPx: 1350 });
  });
});

describe('exportSizeFor', () => {
  /** 4:5 export from a source `widthPx` wide (the height does not matter for fixed formats). */
  const size45 = (slide: Parameters<typeof exportSizeFor>[0], widthPx: number) =>
    exportSizeFor(slide, { widthPx, heightPx: 3000 }, '4:5');
  const crop = (w: number) => makeSlide('crop', { x: (1 - w) / 2, y: 0, w, h: 1 });

  it('downscales to 2160×2700 when the crop of a 12 MP landscape is wider than 2160', () => {
    // prd 3.17.1: crop 0.6 of 4032 → w_src 2419.2 → clamped to 2160
    expect(size45(crop(0.6), 4032)).toEqual({ widthPx: 2160, heightPx: 2700 });
  });

  it('upscales to 1080×1350 when the source is narrower than 1080', () => {
    // prd 3.17.1: below 1080 the slide is upscaled (Instagram minimum)
    expect(size45(makeSlide('fit'), 800)).toEqual({ widthPx: 1080, heightPx: 1350 });
  });

  it('uses the whole source width when mode is fit', () => {
    // prd 3.17.1: fit → w_src = oriented source width; 1500 is a multiple of 4
    expect(size45(makeSlide('fit'), 1500)).toEqual({ widthPx: 1500, heightPx: 1875 });
  });

  it('uses the crop share of the source width when mode is crop', () => {
    // prd 3.17.1: crop → w_src = crop width × source width (0.5 × 3000 = 1500)
    expect(size45(crop(0.5), 3000)).toEqual({ widthPx: 1500, heightPx: 1875 });
  });

  it('ignores the crop rect when mode is fit', () => {
    // prd 3.17.1: fit uses the oriented source width even if a crop rect is present
    const slide = makeSlide('fit', { x: 0.25, y: 0, w: 0.5, h: 1 });

    expect(size45(slide, 2000)).toEqual({ widthPx: 2000, heightPx: 2500 });
  });

  it.each([
    [1501, 1500], // odd → nearest multiple of 4 below
    [1502, 1504], // even but not a multiple of 4 (1502 · 5/4 = 1877.5) → ties round up
    [1503, 1504],
    [1499.6, 1500], // fractional crop width
    [1081, 1080],
    [2159, 2160],
  ])('rounds w_src %d to the multiple of 4 %d', (srcPx, widthPx) => {
    // prd 3.17.1 (deviation): W is a multiple of 4 so H = W · 5 / 4 is an integer
    expect(size45(makeSlide('fit'), srcPx)).toEqual({
      widthPx,
      heightPx: (widthPx * 5) / 4,
    });
  });

  it('gives an integral 4:5 size within 1080…2160 when the source width varies', () => {
    // prd 3.17.1 / contract 2.4: 1080×1350 … 2160×2700, 4:5
    for (let srcPx = 500; srcPx <= 5000; srcPx += 0.7) {
      const { widthPx, heightPx } = size45(crop(0.7), srcPx);

      expect(Number.isInteger(widthPx) && Number.isInteger(heightPx)).toBe(true);
      expect(heightPx * 4).toBe(widthPx * 5);
      expect(widthPx).toBeGreaterThanOrEqual(1080);
      expect(widthPx).toBeLessThanOrEqual(2160);
    }
  });

  it.each([0, -100, Number.NaN, Number.POSITIVE_INFINITY])(
    'falls back to 1080×1350 when the source width is %d',
    (srcPx) => {
      expect(size45(makeSlide('fit'), srcPx)).toEqual({ widthPx: 1080, heightPx: 1350 });
    },
  );
});

describe('exportSizeFor in other formats', () => {
  const FULL_FRAME = { x: 0, y: 0, w: 1, h: 1 };
  const original = makeSlide('crop', FULL_FRAME);
  const src = (widthPx: number, heightPx: number) => ({ widthPx, heightPx });

  it.each([
    ['4:5', 1500, { widthPx: 1500, heightPx: 1875 }],
    ['3:4', 1500, { widthPx: 1500, heightPx: 2000 }],
    ['1:1', 1500, { widthPx: 1500, heightPx: 1500 }],
    ['3:4', 4032, { widthPx: 2160, heightPx: 2880 }],
    ['1:1', 800, { widthPx: 1080, heightPx: 1080 }],
  ] as const)('sizes a %s fit slide from a w_src of %d as %o', (format, srcPx, expected) => {
    // prd 3.22.3: W = clamp(round_step(w_src), 1080, 2160), H = W / format aspect
    expect(exportSizeFor(makeSlide('fit'), src(srcPx, 3000), format)).toEqual(expected);
  });

  it.each([
    [1501, 1500],
    [1505, 1500], // 1505 / 12 = 125.4 → 1500 (a multiple of 4 only, 1504, would give H 2005.33)
    [1507, 1512],
    [1081, 1080],
    [2159, 2160],
  ])('rounds a 3:4 w_src of %d to the multiple of 12 %d', (srcPx, widthPx) => {
    // prd 3.22.3 (step correction): 3:4 needs W ≡ 0 mod 12 for an integral H = 4W/3 with W ≡ 0 mod 4
    expect(exportSizeFor(makeSlide('fit'), src(srcPx, 3000), '3:4')).toEqual({
      widthPx,
      heightPx: (widthPx * 4) / 3,
    });
  });

  it.each(['4:5', '3:4', '1:1'] as const)(
    'gives integral sizes with the exact %s aspect within 1080…2160 when w_src varies',
    (format) => {
      // prd 3.22.3: for fixed formats W is rounded so that H is an integer
      const [aw, ah] = format.split(':').map(Number) as [number, number];
      for (let srcPx = 500; srcPx <= 5000; srcPx += 0.7) {
        const { widthPx, heightPx } = exportSizeFor(makeSlide('fit'), src(srcPx, 3000), format);

        expect(Number.isInteger(widthPx) && Number.isInteger(heightPx)).toBe(true);
        expect(widthPx % 4).toBe(0);
        expect(heightPx * aw).toBe(widthPx * ah);
        expect(widthPx).toBeGreaterThanOrEqual(1080);
        expect(widthPx).toBeLessThanOrEqual(2160);
      }
    },
  );

  it('sizes a 1:1 crop from the crop share of the source width', () => {
    // prd 3.17.1 / 3.22.3: crop → w_src = crop.w × source width (0.75 × 2400 = 1800)
    const slide = makeSlide('crop', { x: 0.125, y: 0, w: 0.75, h: 1 });

    expect(exportSizeFor(slide, src(2400, 1800), '1:1')).toEqual({ widthPx: 1800, heightPx: 1800 });
  });

  it('keeps the oriented source aspect when the format is original', () => {
    // prd 3.22.3: original → W from the full source width, H = round(W · srcH / srcW)
    expect(exportSizeFor(original, src(4032, 3024), 'original')).toEqual({
      widthPx: 2160,
      heightPx: 1620,
    });
    expect(exportSizeFor(original, src(1500, 2000), 'original')).toEqual({
      widthPx: 1500,
      heightPx: 2000,
    });
  });

  it('upscales an original narrower than 1080 to width 1080 with its own aspect', () => {
    // prd 3.22.3: W = clamp(round4(600), 1080, 2160) = 1080, H = round(1080 · 800 / 600)
    expect(exportSizeFor(original, src(600, 800), 'original')).toEqual({
      widthPx: 1080,
      heightPx: 1440,
    });
  });

  it('rounds H of an original to the nearest pixel when the aspect is not integral', () => {
    // prd 3.22.3: no integer-step requirement for original; W = 1704, H = 1704 · 1001 / 1703 = 1001.6
    const size = exportSizeFor(original, src(1703, 1001), 'original');

    expect(size).toEqual({ widthPx: 1704, heightPx: 1002 });
    expect(Math.abs(size.widthPx / size.heightPx / (1703 / 1001) - 1)).toBeLessThan(0.01);
  });

  it('scales a very tall original down so the long side is 4096', () => {
    // prd 3.22.3: 1:4 → 1080×4320 > 4096 → 1024×4096 (aspect kept)
    expect(exportSizeFor(original, src(1000, 4000), 'original')).toEqual({
      widthPx: 1024,
      heightPx: 4096,
    });
  });

  it('keeps a 4:1 panorama original within 4096 without scaling', () => {
    // prd 3.22.3: W ≤ 2160 → a wide original never reaches the 4096 cap
    expect(exportSizeFor(original, src(8000, 2000), 'original')).toEqual({
      widthPx: 2160,
      heightPx: 540,
    });
  });

  it.each([
    [0, 0],
    [Number.NaN, 3000],
    [3000, 0],
    [-100, 300],
  ])('falls back to 1080×1350 for an original of size %d×%d', (w, h) => {
    expect(exportSizeFor(original, src(w, h), 'original')).toEqual({
      widthPx: 1080,
      heightPx: 1350,
    });
  });
});

describe('previewSizeFor', () => {
  const original = makeSlide('crop', { x: 0, y: 0, w: 1, h: 1 });
  const SRC = { widthPx: 4032, heightPx: 3024 };

  it.each([
    ['4:5', { widthPx: 360, heightPx: 450 }],
    ['3:4', { widthPx: 360, heightPx: 480 }],
    ['1:1', { widthPx: 360, heightPx: 360 }],
    ['original', { widthPx: 360, heightPx: 270 }],
  ] as const)('gives width 360 with the %s aspect', (format, expected) => {
    // prd 3.22.3: preview size = width 360 px with the same aspect
    expect(previewSizeFor(original, SRC, format)).toEqual(expected);
  });

  it('caps the long side of a very tall original preview at 900 keeping the aspect', () => {
    // prd 3.22.3 + engineering cap 360 · 2.5: 1:4 → 360×1440 → 225×900
    expect(previewSizeFor(original, { widthPx: 1000, heightPx: 4000 }, 'original')).toEqual({
      widthPx: 225,
      heightPx: 900,
    });
  });

  it('falls back to 4:5 for an original with an unusable source size', () => {
    expect(previewSizeFor(original, { widthPx: 0, heightPx: 0 }, 'original')).toEqual({
      widthPx: 360,
      heightPx: 450,
    });
  });
});
