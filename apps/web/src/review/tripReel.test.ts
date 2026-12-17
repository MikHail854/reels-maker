import { expect, it, vi } from 'vitest';

import { selectClip } from './carousel';
import { suggestMoment } from './moment';
import { fitTrip, splitReels, tripShots } from './tripReel';

vi.mock('./moment', () => ({ suggestMoment: vi.fn() }));
const photo = () => Promise.reject(new Error('Photos must be decoded lazily'));

it('balances a series without repeating or dropping scenes', () => {
  const sources = Array.from({ length: 36 }, () => ({ photo: () => photo() }));
  const reels = splitReels(sources);
  expect(reels.map((part) => part.length)).toEqual([12, 12, 12]);
  expect(reels.flat().map((s) => 'photo' in s && s.photo)).toEqual(sources.map((s) => s.photo));
});

it('keeps long manual selections within their original bounds across multiple reels', () => {
  const file = new File([], 'manual.mp4');
  const reels = splitReels(Array.from({ length: 21 }, () => ({ file, start: 10, end: 70 })));
  expect(reels.flat()).toHaveLength(21);
  expect(reels.every((part) => part.length * 3 <= 30)).toBe(true);
  expect(reels[0]?.[0]).toEqual({ file, start: 38.5, end: 41.5 });
});

it('uses uploaded videos outside carousels and preserves manual ranges in time order', async () => {
  const auto = new File([], 'auto.mp4');
  const manual = new File([], 'manual.mp4');
  selectClip(manual, { start: 3, end: 6 });
  vi.mocked(suggestMoment).mockResolvedValueOnce({ start: 2, end: 7 });
  const { shots } = await tripShots(
    [
      { id: 'm', kind: 'video', capturedAt: 3 },
      { id: 'p', kind: 'photo', capturedAt: 2 },
      { id: 'a', kind: 'video', capturedAt: 1 },
    ],
    new Map([
      ['m', manual],
      ['a', auto],
      ['p', new File([], 'p.jpg')],
    ]),
    [{ itemId: 'a', reason: 'unsupported' }],
    photo,
    new AbortController().signal,
    vi.fn(),
  );
  expect(suggestMoment).toHaveBeenCalledTimes(1);
  expect(shots).toHaveLength(3);
  expect(shots[0]).toEqual({ file: auto, start: 2, end: 7 });
  expect(shots[1]).toHaveProperty('photo');
  expect(shots[2]).toEqual({ file: manual, start: 3, end: 6 });
});

it('keeps late videos even with more than three minutes of photos', () => {
  const file = new File([], 'last.mp4');
  const shots = fitTrip([
    ...Array.from({ length: 200 }, (_, time) => ({ time, manual: false, shot: { photo } })),
    { time: 201, manual: false, shot: { file, start: 0, end: 5 } },
  ]);
  expect(shots).toHaveLength(59);
  expect(shots.at(-1)).toEqual({ file, start: 0, end: 5 });
});
