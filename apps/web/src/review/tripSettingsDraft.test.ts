import { CAROUSEL_SIZE_MAX, CAROUSEL_SIZE_MIN, type DateRange } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import { OPEN_TO_WALL_MS } from '../app/dateRange';
import {
  clampCarouselSize,
  draftChange,
  draftOf,
  draftRange,
  isDraftDirty,
  type DraftSource,
} from './tripSettingsDraft';

const JULY: DateRange = { fromWallMs: Date.UTC(2026, 6, 1), toWallMs: Date.UTC(2026, 6, 15) - 1 };

const SETTINGS: DraftSource = { carouselSize: 10, look: 'natural', dateRange: null };

describe('draftOf', () => {
  it('copies size and look and leaves both dates empty when no range is set', () => {
    const draft = draftOf(SETTINGS);

    expect(draft).toEqual({ carouselSize: 10, look: 'natural', fromDay: '', toDay: '' });
  });

  it('turns a stored range into date-input values when a range is set', () => {
    const draft = draftOf({ ...SETTINGS, dateRange: JULY });

    expect(draft.fromDay).toBe('2026-07-01');
    expect(draft.toDay).toBe('2026-07-14');
  });
});

describe('draftChange', () => {
  // prd 3.22.6.5: an untouched draft applies nothing
  it('is empty when the draft equals the settings', () => {
    const change = draftChange(SETTINGS, draftOf(SETTINGS));

    expect(change).toEqual({});
    expect(isDraftDirty(SETTINGS, draftOf(SETTINGS))).toBe(false);
  });

  it('is empty when the stored range round-trips through the draft unchanged', () => {
    const settings = { ...SETTINGS, dateRange: JULY };

    expect(draftChange(settings, draftOf(settings))).toEqual({});
  });

  // prd 3.22.6.5: «Применить» rebuilds with the edited values only
  it('holds only the edited fields when size and look are changed', () => {
    const draft = { ...draftOf(SETTINGS), carouselSize: 6, look: 'film' as const };

    const change = draftChange(SETTINGS, draft);

    expect(change).toEqual({ carouselSize: 6, look: 'film' });
    expect(isDraftDirty(SETTINGS, draft)).toBe(true);
  });

  // prd 3.21: an open end of the range stays open
  it('carries the new range with an open end when only the start date is typed', () => {
    const draft = { ...draftOf(SETTINGS), fromDay: '2026-07-01' };

    const change = draftChange(SETTINGS, draft);

    expect(change).toEqual({
      dateRange: { fromWallMs: Date.UTC(2026, 6, 1), toWallMs: OPEN_TO_WALL_MS },
    });
  });

  it('carries a null range when both dates are cleared', () => {
    const settings = { ...SETTINGS, dateRange: JULY };
    const draft = { ...draftOf(settings), fromDay: '', toDay: '' };

    expect(draftChange(settings, draft)).toEqual({ dateRange: null });
  });
});

describe('draftRange', () => {
  it('is null when both dates are empty', () => {
    expect(draftRange(draftOf(SETTINGS))).toBeNull();
  });
});

describe('clampCarouselSize', () => {
  // prd 3.22.6.5: stepper 3–20
  it('keeps the value inside 3..20 when it is out of range', () => {
    expect(clampCarouselSize(1)).toBe(CAROUSEL_SIZE_MIN);
    expect(clampCarouselSize(25)).toBe(CAROUSEL_SIZE_MAX);
    expect(clampCarouselSize(7)).toBe(7);
  });
});
