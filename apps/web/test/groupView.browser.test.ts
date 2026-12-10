/**
 * The selected day group of the review (prd 3.22.6.4): publication numbers in effective order
 * (prd 3.22.6.6), the «Не сохраняется» row (prd 3.22.6.8), the «Добавить фото» tile only below
 * 20 slides, photo-only slide counts (prd 3.22.6.10) and the «Формат» selector (prd 3.22.3).
 * The group comes from the real read model (`reviewModel`); without a session the slide
 * thumbnails do not load, which is enough for the row structure.
 */
import { EMPTY_PLAN_OVERRIDES, type PlanOverrides, type TripPlan } from '@trip-pack/core';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { t, tPlural } from '../src/app/i18n/ru';
import { appStore } from '../src/app/store';
import { GroupView } from '../src/review/GroupView';
import { type EntryModel, reviewModel } from '../src/review/layout';
import { may, planOf, UTC_START } from '../src/review/testPlan';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const initial = appStore.getState();
let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  host?.remove();
  root = null;
  host = null;
  appStore.setState(initial, true);
});

const range = (prefix: string, n: number): string[] =>
  Array.from({ length: n }, (_, i) => `${prefix}-${String(i + 1)}`);

/**
 * One day with three carousels: `a` excluded from saving (3 slides), `b` full (20 slides), `c`
 * (2 photo slides + a video in the chapter) moved first by `carouselOrder`.
 */
function dayGroup(): EntryModel {
  const base = planOf([
    { id: 'a', dateFrom: may(1, 9), slides: range('a', 3) },
    { id: 'b', dateFrom: may(1, 12), slides: range('b', 20) },
    { id: 'c', dateFrom: may(1, 15), slides: range('c', 2) },
  ]);
  const plan = {
    ...base,
    chapters: base.chapters.map((c) => (c.id === 'c' ? { ...c, videoIds: ['c-video'] } : c)),
  } as TripPlan;
  const overrides: PlanOverrides = {
    ...EMPTY_PLAN_OVERRIDES,
    carouselOrder: ['c'],
    carousels: { a: { excludedFromExport: true } },
  };
  const entry = reviewModel(plan, overrides, UTC_START).entries[0];
  if (entry === undefined) throw new Error('no day group');
  return entry;
}

function mount(entry: EntryModel): HTMLElement {
  const el = document.createElement('div');
  document.body.append(el);
  host = el;
  const r = createRoot(el);
  root = r;
  act(() => {
    r.render(
      createElement(GroupView, {
        entry,
        look: 'natural',
        format: '4:5',
        suspects: [],
        editingKey: null,
        onEdit: () => undefined,
        renderEditor: () => null,
        onOpenSlide: () => undefined,
        onOpenSuspect: () => undefined,
        onAdd: () => undefined,
        onSave: () => undefined,
        onMove: () => undefined,
      }),
    );
  });
  return el;
}

function rowEl(el: HTMLElement, key: string): HTMLElement {
  const row = el.querySelector<HTMLElement>(`[data-testid="carousel-row"][data-key="${key}"]`);
  if (row === null) throw new Error(`no row ${key}`);
  return row;
}

function inRow(el: HTMLElement, key: string, testId: string): HTMLElement | null {
  return rowEl(el, key).querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

function formatButton(el: HTMLElement, label: string): HTMLButtonElement {
  const button = [
    ...el.querySelectorAll<HTMLButtonElement>('[data-testid="format-selector"] button'),
  ].find((b) => b.textContent === label);
  if (button === undefined) throw new Error(`no format ${label}`);
  return button;
}

describe('GroupView rows', () => {
  // prd 3.22.6.8: «Не сохраняется», no number, dimmed (data-excluded)
  it('marks the row excluded from saving without a number when «Не сохранять» is on', () => {
    const el = mount(dayGroup());

    expect(inRow(el, 'a', 'row-not-saved')?.textContent).toBe(t('review.row.notSaved'));
    expect(inRow(el, 'a', 'row-number')).toBeNull();
    expect(rowEl(el, 'a').dataset['excluded']).toBe('true');
    expect(rowEl(el, 'b').dataset['excluded']).toBe('false');
  });

  // prd 3.22.6.6: numbers 01, 02 in effective order, the excluded row skipped
  it('numbers the saved rows in effective order when one row is excluded', () => {
    const el = mount(dayGroup());

    const rows = [...el.querySelectorAll<HTMLElement>('[data-testid="carousel-row"]')];

    expect(rows.map((r) => [r.dataset['key'], r.dataset['number']])).toEqual([
      ['c', '01'],
      ['a', ''],
      ['b', '02'],
    ]);
    expect(inRow(el, 'c', 'row-number')?.textContent).toBe('01');
    expect(inRow(el, 'b', 'row-number')?.textContent).toBe('02');
  });

  // prd 3.22.6.4, 3.19.3: no «Добавить фото» tile at 20 slides
  it('hides the add tile when the carousel has 20 slides', () => {
    const el = mount(dayGroup());

    expect(inRow(el, 'b', 'row-strip')?.dataset['count']).toBe('20');
    expect(inRow(el, 'b', 'row-add')).toBeNull();
  });

  it('shows the add tile when the carousel has fewer than 20 slides', () => {
    const el = mount(dayGroup());

    expect(inRow(el, 'c', 'row-add')?.getAttribute('aria-label')).toBe(t('review.add.open'));
  });

  // prd 3.22.6.10: photos only — the chapter's video is neither counted nor rendered
  it('counts and renders only photo slides when the chapter also has a video', () => {
    const el = mount(dayGroup());

    expect(inRow(el, 'c', 'row-strip')?.dataset['count']).toBe('2');
    expect(rowEl(el, 'c').textContent).toContain(tPlural('review.row.slides', 2));
    expect(el.querySelector('[data-item-id="c-video"]')).toBeNull();
  });
});

describe('GroupView format selector', () => {
  function withFormat(format: 'original' | '4:5') {
    const changeSettings = vi.fn(() => 'rebuilt' as const);
    appStore.setState({
      settings: { ...appStore.getState().settings, format },
      changeSettings,
    });
    return changeSettings;
  }

  // prd 3.22.3: a segment click rebuilds with that format
  it('changes the format when a segment is clicked', () => {
    const changeSettings = withFormat('4:5');
    const el = mount(dayGroup());

    act(() => {
      formatButton(el, t('review.format.1:1')).click();
    });

    expect(changeSettings).toHaveBeenCalledWith({ format: '1:1' });
  });

  it('marks the current format pressed when rendered', () => {
    withFormat('4:5');

    const el = mount(dayGroup());

    expect(formatButton(el, t('review.format.4:5')).getAttribute('aria-pressed')).toBe('true');
    expect(formatButton(el, t('review.format.1:1')).getAttribute('aria-pressed')).toBe('false');
    expect(el.querySelector('[data-testid="format-hint"]')).toBeNull();
  });

  // prd 3.22.3: «Без обрезки» shows the first-slide proportions hint
  it('shows the Instagram hint when the format is «Без обрезки»', () => {
    withFormat('original');

    const el = mount(dayGroup());

    expect(formatButton(el, t('review.format.original')).getAttribute('aria-pressed')).toBe('true');
    expect(el.querySelector('[data-testid="format-hint"]')?.textContent).toBe(
      t('review.format.originalHint'),
    );
  });
});
