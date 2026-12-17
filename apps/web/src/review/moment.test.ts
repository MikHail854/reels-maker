import { expect, it } from 'vitest';

import { frameScore, windowScore } from './moment';

it('prefers consistent footage over a brighter sequence interrupted by a blackout', () => {
  expect(windowScore([8, 8, 8, 8, 8])).toBeGreaterThan(windowScore([20, 20, -40, 20, 20]));
  expect(windowScore([])).toBe(-Infinity);
});

it('prefers visible detail over blackout, clipping and abrupt brightness jumps', () => {
  const dark = new Uint8ClampedArray(256);
  const bright = dark.slice().fill(255);
  const scene = dark.map((_, i) => (i % 8 < 4 ? 90 : 110));
  expect(frameScore(scene)).toBeGreaterThan(frameScore(dark));
  expect(frameScore(scene)).toBeGreaterThan(frameScore(bright));
  expect(frameScore(scene, scene)).toBeGreaterThan(frameScore(scene, dark));
});
