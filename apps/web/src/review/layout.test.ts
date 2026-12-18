import { EMPTY_PLAN_OVERRIDES, type PlanOverrides, SUMMARY_KEY } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import { reviewModel, SECTION_ALL, SECTION_REELS, selectedView } from './layout';
import { may, planOf, UTC_START } from './testPlan';

const IST = { name: 'Стамбул', country: 'Турция' };
const IZM = { name: 'Измир', country: 'Турция' };

function excluded(key: string): PlanOverrides {
  return { ...EMPTY_PLAN_OVERRIDES, carousels: { [key]: { excludedFromExport: true } } };
}

describe('reviewModel', () => {
  // prd 3.22.6.2: «Итоги поездки» first, then the day groups
  it('lists the summary first and then the day groups when the plan has a summary', () => {
    const plan = planOf(
      [
        { id: 'a', dateFrom: may(1), place: IST },
        { id: 'b', dateFrom: may(2), place: IZM },
      ],
      ['a-1', 'b-1'],
    );

    const model = reviewModel(plan, EMPTY_PLAN_OVERRIDES, UTC_START);

    expect(model.entries.map((e) => [e.key, e.title, e.label])).toEqual([
      [SUMMARY_KEY, 'Итоги поездки', null],
      ['day:19844', 'Стамбул', 'День 1 · 1 мая'],
      ['day:19845', 'Измир', 'День 2 · 2 мая'],
    ]);
  });

  // prd 3.22.6.3: the title lists places only when a chapter of the day has one
  it('marks only the groups with a place name when some days have no place', () => {
    const plan = planOf([
      { id: 'a', dateFrom: may(1), place: IST },
      { id: 'b', dateFrom: may(2) },
    ]);

    const model = reviewModel(plan, EMPTY_PLAN_OVERRIDES, UTC_START);

    expect(model.entries.map((e) => [e.title, e.hasPlace])).toEqual([
      ['Стамбул', true],
      ['День 2', false],
    ]);
  });

  // prd 3.22.6.6: summary 00, then 01, 02… in effective order
  it('numbers the summary 00 and the chapter carousels from 01 when none is excluded', () => {
    const plan = planOf(
      [
        { id: 'a', dateFrom: may(1, 9) },
        { id: 'b', dateFrom: may(1, 15) },
      ],
      ['a-1'],
    );

    const model = reviewModel(plan, EMPTY_PLAN_OVERRIDES, UTC_START);

    expect(model.entries.flatMap((e) => e.rows.map((r) => [r.key, r.number]))).toEqual([
      [SUMMARY_KEY, '00'],
      ['a', '01'],
      ['b', '02'],
    ]);
  });

  // prd 3.22.6.8: excluded-from-save → no number, marked excluded; the next one takes its number
  it('gives an excluded carousel no number when «Не сохранять» is on', () => {
    const plan = planOf([
      { id: 'a', dateFrom: may(1, 9) },
      { id: 'b', dateFrom: may(1, 15) },
    ]);

    const rows = reviewModel(plan, excluded('a'), UTC_START).entries[0]?.rows ?? [];

    expect(rows.map((r) => [r.key, r.number, r.excluded])).toEqual([
      ['a', null, true],
      ['b', '01', false],
    ]);
  });

  // prd 3.22.6.6: carouselOrder reorders within the group
  it('orders the rows of a group by carouselOrder when it is set', () => {
    const plan = planOf([
      { id: 'a', dateFrom: may(1, 9) },
      { id: 'b', dateFrom: may(1, 15) },
    ]);
    const overrides = { ...EMPTY_PLAN_OVERRIDES, carouselOrder: ['b'] };

    const rows = reviewModel(plan, overrides, UTC_START).entries[0]?.rows ?? [];

    expect(rows.map((r) => [r.key, r.number])).toEqual([
      ['b', '01'],
      ['a', '02'],
    ]);
  });

  // prd 3.22.6.7: short title = override, else part, else place, else `День {n}`
  it('uses the short title rules for the row titles', () => {
    const plan = planOf([
      { id: 'a', dateFrom: may(1, 8), place: IST, part: 'утро' },
      { id: 'b', dateFrom: may(1, 12), place: IST },
      { id: 'c', dateFrom: may(1, 18) },
      { id: 'd', dateFrom: may(1, 20), place: IST },
    ]);
    const overrides = { ...EMPTY_PLAN_OVERRIDES, carousels: { d: { title: 'Вечер у моря' } } };

    const rows = reviewModel(plan, overrides, UTC_START).entries[0]?.rows ?? [];

    expect(rows.map((r) => r.title)).toEqual(['Утро', 'Стамбул', 'День 1', 'Вечер у моря']);
  });

  // prd 3.22.6.3: a group without carousels keeps its photo count
  it('keeps a group with no carousel with its photo count when its chapters have none', () => {
    const plan = planOf([
      { id: 'a', dateFrom: may(1) },
      { id: 'b', dateFrom: may(2), slides: null },
    ]);

    const entry = reviewModel(plan, EMPTY_PLAN_OVERRIDES, UTC_START).entries[1];

    expect(entry?.rows).toEqual([]);
    expect(entry?.photoCount).toBe(1);
  });

  // prd 3.22.6.2: stats
  it('counts groups, carousels and distinct slide photos when built', () => {
    const plan = planOf(
      [
        { id: 'a', dateFrom: may(1) },
        { id: 'b', dateFrom: may(2) },
      ],
      ['a-1', 'b-2'],
    );

    const model = reviewModel(plan, EMPTY_PLAN_OVERRIDES, UTC_START);

    expect([model.groupCount, model.carouselCount, model.bestCount]).toEqual([2, 3, 6]);
  });
});

describe('selectedView', () => {
  const plan = planOf(
    [
      { id: 'a', dateFrom: may(1) },
      { id: 'b', dateFrom: may(2) },
    ],
    ['a-1'],
  );
  const { entries } = reviewModel(plan, EMPTY_PLAN_OVERRIDES, UTC_START);

  // prd 3.22.6.4: every carousel on open
  it('shows all carousels when nothing was picked', () => {
    expect(selectedView(entries, null)).toBe(SECTION_ALL);
  });

  it.each([SUMMARY_KEY, 'day:19844', SECTION_ALL, SECTION_REELS])(
    'keeps the picked view when it is %s',
    (picked) => {
      expect(selectedView(entries, picked, true)).toBe(picked);
    },
  );

  it('falls back to all carousels when reels are picked but switched off', () => {
    // FEATURES.reels off: the first release has no reels section
    expect(selectedView(entries, SECTION_REELS, false)).toBe(SECTION_ALL);
  });

  it('falls back to all carousels when the picked group disappeared', () => {
    expect(selectedView(entries, 'day:1')).toBe(SECTION_ALL);
  });
});

it('restarts day labels after a long gap and preserves distinct carousel keys', () => {
  const plan = planOf([
    { id: 'a', dateFrom: may(1), place: { name: 'Осака', country: 'Япония' } },
    { id: 'b', dateFrom: may(280), place: IST },
    { id: 'c', dateFrom: may(281), place: IZM },
  ]);
  const { entries } = reviewModel(plan, EMPTY_PLAN_OVERRIDES, UTC_START);
  expect(entries.map((e) => e.dayIndex)).toEqual([1, 1, 2]);
  expect(entries[0]?.tripHeading).toContain('Япония');
  expect(entries[1]?.tripHeading).toContain('Турция');
  expect(entries[2]?.tripHeading).toBeUndefined();
  expect(entries.flatMap((e) => e.rows.map((r) => r.key))).toEqual(['a', 'b', 'c']);
});
