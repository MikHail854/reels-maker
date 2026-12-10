/**
 * The «Другие варианты обложки» row of the carousel editor (prd 3.16.7): up to 4 options that
 * are still slides and not the current cover, in the automatic order; one tap writes the same
 * override as ★ «Сделать обложкой»; hidden when no option qualifies. Without a session the slide
 * thumbnails do not load, which is enough for the row's structure and its edits.
 */
import {
  type Carousel,
  EMPTY_PLAN_OVERRIDES,
  IDENTITY_COLOR,
  type PlanOverrides,
  type Slide,
  type SlideFormat,
} from '@trip-pack/core';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { t } from '../src/app/i18n/ru';
import { appStore } from '../src/app/store';
import { CarouselEditor } from '../src/components/CarouselEditor';
import { setCover, setExcludedFromExport } from '../src/review/edits';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KEY = 'chapter-1';
const ORIGINAL_SET_OVERRIDES = appStore.getState().setOverrides;

type Updater = (current: PlanOverrides) => PlanOverrides;

let root: Root | null = null;
let host: HTMLElement | null = null;

function slide(itemId: string): Slide {
  return {
    itemId,
    mode: 'crop',
    crop: { x: 0, y: 0, w: 1, h: 1 },
    color: IDENTITY_COLOR,
  };
}

function carousel(slides: ReadonlyArray<string>, coverOptions: ReadonlyArray<string>): Carousel {
  return { coverId: slides[0] ?? '', slides: slides.map(slide), coverOptions };
}

/** Renders the editor and records every overrides edit it makes. */
function mount(c: Carousel, format: SlideFormat = '4:5'): { el: HTMLElement; edits: Updater[] } {
  const edits: Updater[] = [];
  appStore.setState({
    setOverrides: (updater: Updater) => {
      edits.push(updater);
    },
  });
  const el = document.createElement('div');
  document.body.append(el);
  host = el;
  const r = createRoot(el);
  root = r;
  act(() => {
    r.render(
      createElement(CarouselEditor, {
        carouselKey: KEY,
        carousel: c,
        look: 'natural',
        format,
        title: 'Стамбул',
        excludedFromExport: false,
        onOpenSlide: () => undefined,
        onReplace: () => undefined,
        onAdd: () => undefined,
      }),
    );
  });
  return { el, edits };
}

function optionIds(el: HTMLElement): string[] {
  return [...el.querySelectorAll<HTMLElement>('[data-testid="cover-option"]')].map(
    (li) => li.dataset['itemId'] ?? '',
  );
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  appStore.setState({ setOverrides: ORIGINAL_SET_OVERRIDES });
  vi.restoreAllMocks();
});

describe('CarouselEditor cover options', () => {
  // prd 3.16.7
  it('shows up to 4 options in the automatic order without the cover when it is the automatic cover', () => {
    const { el } = mount(carousel(['a', 'b', 'c', 'd', 'e', 'f'], ['a', 'b', 'c', 'd', 'e']));

    const group = el.querySelector<HTMLElement>('[data-testid="cover-options"]');

    expect(group?.getAttribute('role')).toBe('group');
    const labelId = group?.getAttribute('aria-labelledby') ?? '';
    expect(document.getElementById(labelId)?.textContent).toBe(t('review.coverOptions'));
    expect(optionIds(el)).toEqual(['b', 'c', 'd', 'e']);
  });

  // prd 3.16.7
  it('skips the current cover and ids that are no longer slides when the user edited the carousel', () => {
    const { el } = mount(carousel(['c', 'a', 'e', 'x'], ['a', 'b', 'c', 'd', 'e']));

    const ids = optionIds(el);

    expect(ids).toEqual(['a', 'e']);
  });

  // prd 3.16.7, prd 3.11.2: one tap = the same override as ★ «Сделать обложкой»
  it('writes the ★ cover override when an option is clicked', () => {
    const { el, edits } = mount(carousel(['a', 'b', 'c', 'd'], ['a', 'b', 'c', 'd']));
    const button = el.querySelector<HTMLButtonElement>(
      '[data-testid="cover-option"][data-item-id="c"] button',
    );

    act(() => {
      button?.click();
    });

    expect(button?.getAttribute('aria-label')).toBe(t('review.coverOption', { n: 3 }));
    expect(edits).toHaveLength(1);
    const written = edits[0]?.(EMPTY_PLAN_OVERRIDES);
    expect(written).toEqual(setCover(EMPTY_PLAN_OVERRIDES, KEY, ['a', 'b', 'c', 'd'], 'c'));
    expect(written?.carousels[KEY]?.coverId).toBe('c');
  });

  // prd 3.16.7
  it('hides the row when no option qualifies', () => {
    const { el } = mount(carousel(['a', 'b', 'c'], ['a', 'x']));

    const group = el.querySelector('[data-testid="cover-options"]');

    expect(group).toBeNull();
    expect(el.querySelectorAll('[data-testid="slide"]')).toHaveLength(3);
  });

  // prd 2.3: plans without coverOptions parse to []
  it('hides the row when the carousel has no cover options', () => {
    const { el } = mount(carousel(['a', 'b', 'c'], []));

    const group = el.querySelector('[data-testid="cover-options"]');

    expect(group).toBeNull();
  });
});

describe('CarouselEditor', () => {
  // prd 3.22.3: «Без обрезки» has no per-slide crop/fit toggle
  it('hides the crop/fit toggle when the format is original', () => {
    const { el } = mount(carousel(['a', 'b'], []), 'original');

    const toggles = el.querySelectorAll('[data-testid="slide-mode"]');

    expect(toggles).toHaveLength(0);
  });

  // prd 3.22.3
  it('shows the crop/fit toggle per slide when the format is fixed', () => {
    const { el } = mount(carousel(['a', 'b'], []), '1:1');

    const toggles = el.querySelectorAll('[data-testid="slide-mode"]');

    expect(toggles).toHaveLength(2);
  });

  // prd 3.22.6.8: «Не сохранять» lives inside the editor
  it('writes excludedFromExport when «Не сохранять» is checked', () => {
    const { el, edits } = mount(carousel(['a', 'b'], []));
    const box = el.querySelector<HTMLInputElement>('[data-testid="exclude-from-export"]');

    act(() => {
      box?.click();
    });

    expect(edits).toHaveLength(1);
    expect(edits[0]?.(EMPTY_PLAN_OVERRIDES)).toEqual(
      setExcludedFromExport(EMPTY_PLAN_OVERRIDES, KEY, true),
    );
  });
});
