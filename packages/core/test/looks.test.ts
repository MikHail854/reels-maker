import { describe, expect, it } from 'vitest';

import {
  CINEMATIC_LUT_INTENSITY,
  FILM_LUT_INTENSITY,
  LOOK_PRESETS,
  lookPreset,
  LUT_IDS,
  LUT_SIZE,
  type LutId,
  WARM_LUT_INTENSITY,
} from '../src/looks/looks';
import { LOOKS } from '../src/types/request';

/** Looks rendered with a LUT (all but `natural`). */
const LUT_LOOKS = LOOKS.filter((look) => look !== 'natural');

describe('lookPreset', () => {
  // prd 2.1
  it('has a preset when given any look', () => {
    expect(Object.keys(LOOK_PRESETS).sort()).toEqual([...LOOKS].sort());
  });

  // prd 3.8.7
  it('returns no LUT and zero intensity when the look is natural', () => {
    const preset = lookPreset('natural');

    expect(preset).toEqual({ lutId: null, intensity: 0 });
  });

  // prd 3.8.7
  it.each([
    { look: 'warm', intensity: WARM_LUT_INTENSITY },
    { look: 'cinematic', intensity: CINEMATIC_LUT_INTENSITY },
    { look: 'film', intensity: FILM_LUT_INTENSITY },
  ] as const)(
    'returns the same-name LUT at its preset intensity when the look is $look',
    ({ look, intensity }) => {
      const preset = lookPreset(look);

      expect(preset).toEqual({ lutId: look, intensity });
    },
  );

  // prd 3.8.7
  it.each(LUT_LOOKS)('has an intensity in (0, 1] when the look is %s', (look) => {
    const { intensity } = lookPreset(look);

    expect(intensity).toBeGreaterThan(0);
    expect(intensity).toBeLessThanOrEqual(1);
  });

  it('maps every LUT id to exactly one look', () => {
    const used = Object.values(LOOK_PRESETS)
      .map((preset) => preset.lutId)
      .filter((id): id is LutId => id !== null);

    expect(new Set(used).size).toBe(used.length);
    expect([...used].sort()).toEqual([...LUT_IDS].sort());
  });

  it('keeps the preset table frozen when imported', () => {
    expect(Object.isFrozen(LOOK_PRESETS)).toBe(true);
    expect(Object.isFrozen(lookPreset('warm'))).toBe(true);
  });
});

describe('LUT_SIZE', () => {
  // prd 3.8.7
  it('equals 33 when read (prd LUT edge length)', () => {
    expect(LUT_SIZE).toBe(33);
  });
});
