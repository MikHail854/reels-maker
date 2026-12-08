import { describe, expect, it } from 'vitest';

import {
  buildSlide,
  estimateEnhance,
  FULL_FRAME,
  frameSlide,
  frameSlideAs,
  IDENTITY_COLOR,
  type Rect,
} from '../src/index';
import { makeFaces, makeFeatures, makePhoto, makeTone } from './factories';

/** Faces with the given boxes (normalized). */
function faces(...boxes: Rect[]) {
  return makeFaces({ boxes });
}

describe('frameSlide — tall sources (a ≤ 0.8)', () => {
  // prd 3.8.2
  it('crops full width centered 0.4·h from the top when there are no faces', () => {
    const framing = frameSlide({ width: 3000, height: 6000, faces: null });

    expect(framing.mode).toBe('crop');
    expect(framing.crop.x).toBe(0);
    expect(framing.crop.w).toBe(1);
    expect(framing.crop.h).toBeCloseTo(0.625);
    expect(framing.crop.y + framing.crop.h / 2).toBeCloseTo(0.4);
  });

  // prd 3.8.2
  it('centers the window on the faces and clamps it to the frame when faces are near the bottom', () => {
    const framing = frameSlide({
      width: 3000,
      height: 6000,
      faces: faces({ x: 0.4, y: 0.9, w: 0.1, h: 0.08 }),
    });

    expect(framing.mode).toBe('crop');
    expect(framing.crop.y + framing.crop.h).toBeCloseTo(1);
  });

  // prd 3.8.1
  it('crops the full frame when the source is exactly 4:5', () => {
    const framing = frameSlide({ width: 4000, height: 5000, faces: null });

    expect(framing).toEqual({ mode: 'crop', crop: { x: 0, y: 0, w: 1, h: 1 } });
  });
});

describe('frameSlide — 0.8 < a < 1.5', () => {
  // prd 3.8.3
  it('crops full height around the image center when there are no faces', () => {
    const framing = frameSlide({ width: 4000, height: 3000, faces: null });

    expect(framing.mode).toBe('crop');
    expect(framing.crop.w).toBeCloseTo(0.6);
    expect(framing.crop.x).toBeCloseTo(0.2);
    expect(framing.crop.h).toBe(1);
  });

  // prd 3.8.3
  it('centers on the faces union when it fits the window', () => {
    const framing = frameSlide({
      width: 4000,
      height: 3000,
      faces: faces({ x: 0.05, y: 0.3, w: 0.1, h: 0.2 }, { x: 0.2, y: 0.3, w: 0.1, h: 0.2 }),
    });

    expect(framing.mode).toBe('crop');
    expect(framing.crop.x).toBe(0); // union center 0.175 → clamped at the left edge
  });

  // prd 3.8.3
  it('falls back to fit when the faces union +10% margin is wider than the window', () => {
    const framing = frameSlide({
      width: 4000,
      height: 3000,
      faces: faces({ x: 0.05, y: 0.3, w: 0.1, h: 0.2 }, { x: 0.55, y: 0.3, w: 0.1, h: 0.2 }),
    });

    expect(framing).toEqual({ mode: 'fit', crop: FULL_FRAME });
  });

  // prd 3.8.3
  it('falls back to fit when only the margin pushes the faces out of the window', () => {
    // union width 0.58 fits the 0.6 window, +10% margin per side (0.696) does not
    const framing = frameSlide({
      width: 4000,
      height: 3000,
      faces: faces({ x: 0.21, y: 0.3, w: 0.58, h: 0.2 }),
    });

    expect(framing.mode).toBe('fit');
  });
});

describe('frameSlide — wide sources (a ≥ 1.5)', () => {
  // prd 3.8.4
  it('fits a panorama when there are no faces', () => {
    expect(frameSlide({ width: 6000, height: 2000, faces: null })).toEqual({
      mode: 'fit',
      crop: FULL_FRAME,
    });
  });

  // prd 3.8.4
  it('crops centered on the faces when their union +10% margin fits the window', () => {
    const framing = frameSlide({
      width: 6000,
      height: 4000,
      faces: faces({ x: 0.6, y: 0.4, w: 0.1, h: 0.2 }),
    });

    expect(framing.mode).toBe('crop');
    expect(framing.crop.w).toBeCloseTo(0.8 / 1.5);
    expect(framing.crop.x + framing.crop.w / 2).toBeCloseTo(0.65);
  });

  // prd 3.8.4
  it('fits when the faces union is wider than the crop window', () => {
    const framing = frameSlide({
      width: 6000,
      height: 2000,
      faces: faces({ x: 0.1, y: 0.4, w: 0.1, h: 0.2 }, { x: 0.8, y: 0.4, w: 0.1, h: 0.2 }),
    });

    expect(framing.mode).toBe('fit');
  });
});

describe('frameSlideAs', () => {
  // prd 3.8.5, prd 3.11.2
  it('returns the full frame when fit is forced', () => {
    expect(frameSlideAs({ width: 4000, height: 3000, faces: null }, 'fit')).toEqual({
      mode: 'fit',
      crop: FULL_FRAME,
    });
  });

  // prd 3.11.2
  it('returns the crop window when crop is forced on a panorama', () => {
    const framing = frameSlideAs({ width: 6000, height: 2000, faces: null }, 'crop');

    expect(framing.mode).toBe('crop');
    expect(framing.crop.w).toBeCloseTo(0.8 / 3);
    expect(framing.crop.x + framing.crop.w / 2).toBeCloseTo(0.5);
  });

  // prd 3.8.5
  it('falls back to fit when the source has no height', () => {
    expect(frameSlideAs({ width: 100, height: 0, faces: null }, 'crop').mode).toBe('fit');
    expect(frameSlide({ width: 100, height: 0, faces: null }).mode).toBe('fit');
  });
});

describe('buildSlide', () => {
  // prd 3.8, prd 3.20.3
  it('frames from the photo dimensions and faces and takes the per-photo enhance estimate', () => {
    const tone = makeTone({ midMean: [0.6, 0.5, 0.4] });
    const photo = makePhoto({
      width: 3000,
      height: 4000,
      features: makeFeatures({ faces: makeFaces(), tone, colorfulness: 0.1 }),
    });

    const slide = buildSlide(photo);

    expect(slide.itemId).toBe(photo.id);
    expect(slide.mode).toBe('crop');
    expect(slide.color).toEqual(estimateEnhance(tone, 0.1));
  });

  // prd 3.20.1: no tone → identity
  it('uses the identity color when the photo has no features or no tone', () => {
    expect(buildSlide(makePhoto({ features: null })).color).toEqual(IDENTITY_COLOR);
    expect(buildSlide(makePhoto({ features: makeFeatures({ tone: null }) })).color).toEqual(
      IDENTITY_COLOR,
    );
  });
});
