import { describe, expect, it } from 'vitest';

import { wasmThreads } from '../src/embedding/embedder';

describe('CLIP WASM thread budget', () => {
  it.each([
    [undefined, 1],
    [Number.NaN, 1],
    [0, 1],
    [1, 1],
    [2, 2],
    [4, 4],
    [8, 4],
    [11, 4],
    [12, 6],
    [32, 6],
  ] as const)(
    'uses %s logical processors to select %s threads',
    (hardwareConcurrency, expected) => {
      expect(wasmThreads({ crossOriginIsolated: true, hardwareConcurrency })).toBe(expected);
    },
  );

  it('requires isolated shared memory for parallel execution', () => {
    expect(wasmThreads({ crossOriginIsolated: false, hardwareConcurrency: 16 })).toBe(1);
  });
});
