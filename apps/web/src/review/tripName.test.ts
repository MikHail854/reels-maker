import { type Chapter, EMPTY_PLAN_OVERRIDES, type Place } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import { chapterOf, may, UTC_START } from './testPlan';
import { defaultTripName, effectiveTripName, withTripName } from './tripName';

function ch(id: string, dateFrom: number, place: Place | null): Chapter {
  return chapterOf({ id, dateFrom, place });
}

describe('defaultTripName', () => {
  // prd 3.22.7.4: most frequent country, nominative month
  it('names the trip by the most frequent country and the month when the trip is in one month', () => {
    const chapters = [
      ch('a', may(1), { name: 'Рим', country: 'Италия' }),
      ch('b', may(2), { name: 'Стамбул', country: 'Турция' }),
      ch('c', may(3), { name: 'Измир', country: 'Турция' }),
    ];

    const name = defaultTripName(chapters, UTC_START, 2024);

    expect(name).toBe('Турция, май');
  });

  it('falls back to the city and then to «Поездка» when no country is known', () => {
    const city = defaultTripName(
      [ch('a', may(1), { name: 'Рим', country: null })],
      UTC_START,
      2024,
    );
    const none = defaultTripName([ch('a', may(1), null)], UTC_START, 2024);

    expect([city, none]).toEqual(['Рим, май', 'Поездка, май']);
  });

  it('joins the first and last month when the trip spans months', () => {
    const chapters = [ch('a', may(30), null), ch('b', Date.UTC(2024, 6, 2, 10), null)];

    const name = defaultTripName(chapters, UTC_START, 2024);

    expect(name).toBe('Поездка, май–июль');
  });

  it('appends the year when it differs from the current year', () => {
    const name = defaultTripName([ch('a', may(1), null)], UTC_START, 2026);

    expect(name).toBe('Поездка, май 2024');
  });
});

describe('effectiveTripName', () => {
  // prd 3.22.7.4: the name edited in the save-all dialog is persisted with the overrides
  it('returns the stored name when the user renamed the trip', () => {
    const overrides = { ...EMPTY_PLAN_OVERRIDES, tripName: 'Анталья' };

    expect(effectiveTripName(overrides, 'Турция, май')).toBe('Анталья');
  });

  it('returns the default name when there is no stored name', () => {
    expect(effectiveTripName(EMPTY_PLAN_OVERRIDES, 'Турция, май')).toBe('Турция, май');
  });
});

describe('withTripName', () => {
  // prd 3.22.7.4
  it('stores the trimmed name when it differs from the default', () => {
    const next = withTripName(EMPTY_PLAN_OVERRIDES, '  Анталья ', 'Турция, май');

    expect(next.tripName).toBe('Анталья');
  });

  it('removes the stored name when the field is blank or equals the default', () => {
    const named = { ...EMPTY_PLAN_OVERRIDES, tripName: 'Анталья' };

    const blank = withTripName(named, '   ', 'Турция, май');
    const same = withTripName(named, 'Турция, май', 'Турция, май');

    expect(['tripName' in blank, 'tripName' in same]).toEqual([false, false]);
  });

  it('returns the same overrides when the name does not change', () => {
    const named = { ...EMPTY_PLAN_OVERRIDES, tripName: 'Анталья' };

    expect(withTripName(named, 'Анталья', 'Турция, май')).toBe(named);
  });
});
