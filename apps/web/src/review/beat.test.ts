import { expect, it } from 'vitest';

import { beat, rankTracks } from './beat';

it('prefers a slower track for photos and a faster track for video', () => {
  const tracks = [136, 100, 118].map((bpm) => ({ file: new File([], String(bpm)), bpm, start: 0 }));
  expect(rankTracks(tracks, 0, 4)[0]?.bpm).toBe(100);
  expect(rankTracks(tracks, 2, 4)[0]?.bpm).toBe(118);
  expect(rankTracks(tracks, 4, 4)[0]?.bpm).toBe(136);
});
import { splitReels } from './tripReel';

it('detects a delayed pulse and aligns cuts to 100 BPM', () => {
  const samples = new Float32Array(40000);
  for (let i = 2200; i < samples.length; i += 600) samples[i] = 1;
  const pulse = beat(samples, 1000);
  expect(pulse).toEqual({ bpm: 100, start: 2.2 });
  const scenes = Array.from({ length: 8 }, () => ({ photo: () => Promise.reject(new Error()) }));
  expect(splitReels(scenes, pulse.bpm)[0]?.[0]).toMatchObject({ frames: 54 });
  const events = new Map(scenes.map((shot, i) => [shot, i < 4 ? 'a' : 'b']));
  expect(splitReels(scenes, 100, events)).toHaveLength(1);
});

it('splits at a chapter boundary when both stories have enough material', () => {
  const scenes = Array.from({ length: 16 }, () => ({ photo: () => Promise.reject(new Error()) }));
  const events = new Map(scenes.map((shot, i) => [shot, i < 7 ? 'a' : 'b']));
  expect(splitReels(scenes, undefined, events).map((part) => part.length)).toEqual([7, 9]);
});

it('rejects silence', () => {
  expect(() => beat(new Float32Array(40000), 1000)).toThrow();
});
