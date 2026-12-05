import { AppError } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import type { HeifProperty } from '../src/heifMeta';
import {
  downscaleFactor,
  drawOriented,
  exifOrientationPlan,
  heifTransformPlan,
} from '../src/orientation';
import { quadrants } from './fixtures/pixels';
import { QUADRANTS_BY_ORIENTATION, quadCanvas } from './fixtures/quad';

describe('exifOrientationPlan', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    'draws orientation %i upright when applied to raw pixels',
    (o) => {
      // prd 2.2: orientation applied exactly once
      const raw = quadCanvas(64, 32);
      const plan = exifOrientationPlan(o, raw.width, raw.height);

      const out = drawOriented(raw, plan, 1, 1);

      expect(quadrants(out)).toEqual(QUADRANTS_BY_ORIENTATION[o]);
      expect([out.width, out.height]).toEqual(o >= 5 ? [32, 64] : [64, 32]);
    },
  );

  it('treats an out-of-range orientation as identity when the tag is invalid', () => {
    const plan = exifOrientationPlan(9, 10, 20);

    expect(plan.matrix).toEqual([1, 0, 0, 1, 0, 0]);
    expect([plan.widthPx, plan.heightPx]).toEqual([10, 20]);
  });
});

/** Quadrants of a 128×128 quad source after the HEIF transforms (expectations measured with libheif). */
function heifQuadrants(props: HeifProperty[], scale = 1): { q: string[]; size: number[] } {
  const src = quadCanvas(128 * scale, 128 * scale);
  const plan = heifTransformPlan(props, 128, 128);
  const out = drawOriented(src, plan, scale, scale);
  return { q: quadrants(out), size: [out.width, out.height] };
}

describe('heifTransformPlan', () => {
  it('rotates counter-clockwise when irot is 90', () => {
    expect(heifQuadrants([{ type: 'irot', ccwDeg: 90 }]).q).toEqual(['G', 'W', 'R', 'B']);
  });

  it('flips top and bottom when imir axis is 0, as libheif does', () => {
    expect(heifQuadrants([{ type: 'imir', axis: 0 }]).q).toEqual(['B', 'W', 'R', 'G']);
  });

  it('flips left and right when imir axis is 1, as libheif does', () => {
    expect(heifQuadrants([{ type: 'imir', axis: 1 }]).q).toEqual(['G', 'R', 'W', 'B']);
  });

  it('applies irot then imir in ipma order when both are present', () => {
    // irot 90 → [G, W, R, B]; then mirror left↔right → [W, G, B, R]
    const props: HeifProperty[] = [
      { type: 'irot', ccwDeg: 90 },
      { type: 'imir', axis: 1 },
    ];

    expect(heifQuadrants(props).q).toEqual(['W', 'G', 'B', 'R']);
  });

  it('crops to the clean aperture when clap is present', () => {
    // centre offset (+32, +32) of a 64×64 window → the bottom-right (white) quadrant
    const clap: HeifProperty = {
      type: 'clap',
      widthN: 64,
      widthD: 1,
      heightN: 64,
      heightD: 1,
      horizOffN: 32,
      horizOffD: 1,
      vertOffN: 32,
      vertOffD: 1,
    };

    const r = heifQuadrants([clap]);

    expect(r.q).toEqual(['W', 'W', 'W', 'W']);
    expect(r.size).toEqual([64, 64]);
  });

  it('crops in rotated coordinates when clap follows irot', () => {
    // after irot 90 the top-left quadrant is green; crop the top-left 64×64
    const clap: HeifProperty = {
      type: 'clap',
      widthN: 64,
      widthD: 1,
      heightN: 64,
      heightD: 1,
      horizOffN: -32,
      horizOffD: 1,
      vertOffN: -32,
      vertOffD: 1,
    };

    expect(heifQuadrants([{ type: 'irot', ccwDeg: 90 }, clap]).q).toEqual(['G', 'G', 'G', 'G']);
  });

  it('keeps the layout when source and output are scaled', () => {
    const r = heifQuadrants([{ type: 'irot', ccwDeg: 270 }], 0.5);

    expect(r.q).toEqual(['B', 'R', 'W', 'G']);
    expect(r.size).toEqual([64, 64]);
  });

  it('raises E_DECODE_FAILED when the clean aperture lies outside the image', () => {
    const clap: HeifProperty = {
      type: 'clap',
      widthN: 200,
      widthD: 1,
      heightN: 64,
      heightD: 1,
      horizOffN: 0,
      horizOffD: 1,
      vertOffN: 0,
      vertOffD: 1,
    };

    expect(() => heifTransformPlan([clap], 128, 128)).toThrow(AppError);
  });
});

describe('downscaleFactor', () => {
  it('never upscales when the image is smaller than the target', () => {
    // prd 3.2.2: tier 2 is "≤ 512", never upscaled
    expect(downscaleFactor(100, 50, 512)).toBe(1);
  });

  it('scales the long side to the target when the image is larger', () => {
    expect(downscaleFactor(1024, 512, 512)).toBe(0.5);
  });
});
