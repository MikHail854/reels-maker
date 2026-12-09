import { IDENTITY_COLOR, type SlideColor } from '@trip-pack/core';
import { describe, expect, inject, it } from 'vitest';

import { SlideRenderer, exportSizeFor } from '../src/renderSlide';
import { countingLutLoader, makeSlide, testCardBitmap } from './helpers';

/**
 * Render timing bench (prd 3.20.8: the enhance pass costs ≤ 15 % of export time). Runs only with
 * `pnpm --filter @trip-pack/render-web test:perf` (GPU, no SwiftShader); numbers go to docs/perf.md.
 * Measures `renderToJpeg` of one 12 MP landscape crop slide (2160×2700, the export path:
 * upload + mipmaps + passes + JPEG encode) per colour; the source copy is made outside the timer.
 * `firstMs` = the first render of each colour (its shader variant is compiled then).
 */
const SOURCE = [4032, 3024] as const;
const WARMUP = 2;
const RUNS = 20;

const WB_ONLY: SlideColor = { ...IDENTITY_COLOR, wbGain: [1.06, 1, 0.94] };
const FULL: SlideColor = {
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
const NO_LOCAL_TONE: SlideColor = { ...FULL, shadows: 0, highlights: 0 };

function webglRendererName(): string {
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
  if (gl === null) return 'no WebGL2';
  try {
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return String(gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER));
  } finally {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
};

describe.runIf(inject('perf'))('render timing bench', () => {
  it('records the export render time per slide with and without the enhance passes', async () => {
    const source = await testCardBitmap(SOURCE[0], SOURCE[1]);
    const crop = { x: 0.2, y: 0, w: (SOURCE[1] * 0.8) / SOURCE[0], h: 1 };
    const size = exportSizeFor(
      { mode: 'crop', crop },
      { widthPx: SOURCE[0], heightPx: SOURCE[1] },
      '4:5',
    );
    const renderer = new SlideRenderer({ loadLut: countingLutLoader().load });
    const cases: ReadonlyArray<readonly [string, SlideColor]> = [
      ['identity', IDENTITY_COLOR],
      ['wb only', WB_ONLY],
      ['enhance, no local tone', NO_LOCAL_TONE],
      ['enhance, full (base pass)', FULL],
    ];
    const timings: Record<string, number> = {};
    const firstRender: Record<string, number> = {};
    try {
      for (const [name, color] of cases) {
        const runs: number[] = [];
        for (let i = 0; i < WARMUP + RUNS; i++) {
          const bitmap = await createImageBitmap(source);
          const start = performance.now();
          const blob = await renderer.renderToJpeg({
            slide: makeSlide('crop', crop, color),
            bitmap,
            look: 'film',
            size,
          });
          const elapsed = performance.now() - start;
          if (i === 0) firstRender[name] = elapsed;
          if (i >= WARMUP) runs.push(elapsed);
          expect(blob.size).toBeGreaterThan(0);
        }
        timings[name] = median(runs);
      }
    } finally {
      renderer.dispose();
      source.close();
    }

    console.info(
      JSON.stringify(
        {
          webgl: webglRendererName(),
          ua: navigator.userAgent,
          size,
          medianMs: timings,
          // first render of each colour: includes compiling its shader variant (LUT parse on the first)
          firstMs: firstRender,
        },
        null,
        2,
      ),
    );
  });
});
