import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';
import { expect, it } from 'vitest';

import { reelFrames, reelPhotoSize, renderReel } from '../src/reel';

const photo = () => createImageBitmap(new ImageData(120, 80));

it('quantizes selected intervals and rejects reversed clips', () => {
  const file = new File([], 'test.mp4');
  expect(reelFrames({ photo })).toBe(60);
  expect(reelFrames({ file, start: 1, end: 1.5 })).toBe(15);
  expect(() => reelFrames({ file, start: 2, end: 1 })).toThrow(RangeError);
});

it('encodes a silent vertical reel from a photo and a trimmed video', async () => {
  const signal = new AbortController().signal;
  const first = await renderReel([{ photo }], signal, () => undefined);
  const file = new File([first], 'test.mp4', { type: first.type });
  const blob = await renderReel([{ photo }, { file, start: 0.5, end: 1 }], signal, () => undefined);
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
  try {
    const track = await input.getPrimaryVideoTrack();
    expect(track?.displayWidth).toBe(1080);
    expect(track?.displayHeight).toBe(1920);
    expect(await input.getPrimaryAudioTrack()).toBeNull();
    expect(await input.computeDuration()).toBeCloseTo(2.5, 2);
  } finally {
    input.dispose();
  }
}, 30000);

it('requests enough pixels to fill the frame with a landscape or portrait photo', () => {
  expect(reelPhotoSize({ width: 4000, height: 3000 })).toEqual({ widthPx: 2560, heightPx: 1920 });
  expect(reelPhotoSize({ width: 1080, height: 2160 })).toEqual({ widthPx: 1080, heightPx: 2160 });
});

it('fills the whole frame with a landscape photo, cropped around the faces', async () => {
  // Left half red, right half blue; the only face is on the right.
  const landscape = () => {
    const canvas = new OffscreenCanvas(1600, 900);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.fillStyle = 'red';
    ctx.fillRect(0, 0, 800, 900);
    ctx.fillStyle = 'blue';
    ctx.fillRect(800, 0, 800, 900);
    return createImageBitmap(canvas);
  };
  const faces = {
    count: 1,
    boxes: [{ x: 0.8, y: 0.4, w: 0.1, h: 0.2 }],
    smile: 0,
    eyesOpen: 0,
    jawOpen: 0,
    identities: [null],
  };

  const blob = await renderReel(
    [{ photo: landscape, faces, frames: 10 }],
    new AbortController().signal,
    () => undefined,
  );

  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('Missing video');
    const frame = await new CanvasSink(track).getCanvas(0);
    const ctx = frame?.canvas.getContext('2d') as OffscreenCanvasRenderingContext2D | null;
    if (!ctx) throw new Error('Missing frame');
    for (const [x, y] of [
      [20, 20],
      [1060, 20],
      [540, 960],
      [20, 1900],
      [1060, 1900],
    ] as const) {
      const [r = 255, , b = 0] = ctx.getImageData(x, y, 1, 1).data;
      expect(r).toBeLessThan(60);
      expect(b).toBeGreaterThan(200);
    }
  } finally {
    input.dispose();
  }
}, 30000);
