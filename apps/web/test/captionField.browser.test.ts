/**
 * Caption row of the review (prd 3.22.8.1, T63): the debounced edit (500 ms), clearing, «Другой
 * вариант», «Скопировать» with the toast, the rows of a group (summary and «Не сохраняется» ones
 * included) and the phone layout at 360 px.
 */
import {
  EMPTY_PLAN_OVERRIDES,
  type PlanCaption,
  type PlanCaptions,
  type PlanOverrides,
} from '@trip-pack/core';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import '../src/index.css'; // real layout for the phone viewport test

import { t } from '../src/app/i18n/ru';
import { appStore } from '../src/app/store';
import { TOAST_DURATION_MS } from '../src/components/ui/Toast';
import {
  CAPTION_EDIT_DEBOUNCE_MS,
  CaptionField,
  type CaptionFieldProps,
} from '../src/review/CaptionField';
import { GroupView } from '../src/review/GroupView';
import { reviewModel } from '../src/review/layout';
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
  vi.useRealTimers();
});

function render(node: ReactNode): HTMLElement {
  const el = document.createElement('div');
  document.body.append(el);
  host = el;
  const r = createRoot(el);
  root = r;
  act(() => {
    r.render(node);
  });
  return el;
}

function byTestId<T extends HTMLElement = HTMLElement>(el: ParentNode, id: string): T {
  const found = el.querySelector<T>(`[data-testid="${id}"]`);
  if (found === null) throw new Error(`missing [data-testid="${id}"]`);
  return found;
}

const valueProperty = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');

/** Focuses a controlled input and sets its value the way React notices (native setter + `input`). */
function typeInto(input: HTMLInputElement, value: string): void {
  act(() => {
    input.focus();
    valueProperty?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

type Spies = {
  readonly onCommit: ReturnType<typeof vi.fn<(text: string) => void>>;
  readonly onOtherVariant: ReturnType<typeof vi.fn<() => void>>;
  readonly onNotice: ReturnType<typeof vi.fn<(message: string) => void>>;
  readonly copy: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;
};

function field(props: Partial<CaptionFieldProps> = {}): { el: HTMLElement; spies: Spies } {
  const spies: Spies = {
    onCommit: vi.fn<(text: string) => void>(),
    onOtherVariant: vi.fn<() => void>(),
    onNotice: vi.fn<(message: string) => void>(),
    copy: vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined),
  };
  const el = render(
    createElement(CaptionField, {
      title: 'Тбилиси',
      text: 'Генерированная подпись про старый город и тёплый вечер 🌇',
      edited: false,
      ...spies,
      ...props,
    }),
  );
  return { el, spies };
}

const input = (el: HTMLElement): HTMLInputElement =>
  byTestId<HTMLInputElement>(el, 'caption-input');

describe('CaptionField edit', () => {
  // prd 3.22.8.1: editing writes `text`, debounced 500 ms
  it('commits the last typed text once when 500 ms pass after the last keystroke', () => {
    vi.useFakeTimers();
    const { el, spies } = field();

    typeInto(input(el), 'Свой текст');
    advance(CAPTION_EDIT_DEBOUNCE_MS - 1);
    typeInto(input(el), 'Свой текст 2');
    advance(CAPTION_EDIT_DEBOUNCE_MS - 1);
    const before = spies.onCommit.mock.calls.length;
    advance(1);

    expect(before).toBe(0);
    expect(spies.onCommit.mock.calls).toEqual([['Свой текст 2']]);
  });

  it('commits the pending text at once when the field loses focus', () => {
    vi.useFakeTimers();
    const { el, spies } = field();
    typeInto(input(el), 'Свой текст');

    act(() => {
      input(el).blur();
    });

    expect(spies.onCommit.mock.calls).toEqual([['Свой текст']]);
  });

  it('commits the pending text at once when Enter is pressed', () => {
    vi.useFakeTimers();
    const { el, spies } = field();
    typeInto(input(el), 'Свой текст');

    act(() => {
      input(el).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    expect(spies.onCommit.mock.calls).toEqual([['Свой текст']]);
  });

  it('commits the pending text when the row unmounts before the debounce ends', () => {
    vi.useFakeTimers();
    const { el, spies } = field();
    typeInto(input(el), 'Свой текст');

    act(() => {
      root?.unmount();
    });
    root = null;

    expect(spies.onCommit.mock.calls).toEqual([['Свой текст']]);
  });

  // prd 3.22.8.1: clearing the field removes `text`
  it('commits an empty text and keeps the field empty while it has focus when cleared', () => {
    vi.useFakeTimers();
    const { el, spies } = field({ text: 'Своя подпись', edited: true });

    typeInto(input(el), '');
    advance(CAPTION_EDIT_DEBOUNCE_MS);

    expect(spies.onCommit.mock.calls).toEqual([['']]);
    expect(input(el).value).toBe('');
  });

  it('shows the displayed caption again when a cleared field loses focus', () => {
    const { el } = field({ text: 'Своя подпись', edited: true });
    typeInto(input(el), '');

    act(() => {
      input(el).blur();
    });

    expect(input(el).value).toBe('Своя подпись');
  });
});

describe('CaptionField buttons', () => {
  it('reports the failure when the clipboard writer throws synchronously', async () => {
    const copy = vi.fn<(text: string) => Promise<void>>().mockImplementation(() => {
      throw new TypeError('navigator.clipboard is undefined');
    });
    const { el, spies } = field({ copy });

    await act(async () => {
      byTestId(el, 'caption-copy').click();
      await Promise.resolve();
    });

    expect(spies.onNotice).toHaveBeenCalledWith(t('review.caption.copyFailed'));
  });

  // prd 3.22.8.1: «Другой вариант» sets variant + 1 and removes text
  it('asks for the next variant after flushing a pending edit when «Другой вариант» is clicked', () => {
    vi.useFakeTimers();
    const { el, spies } = field();
    typeInto(input(el), 'Свой текст');
    const order: string[] = [];
    spies.onCommit.mockImplementation(() => order.push('commit'));
    spies.onOtherVariant.mockImplementation(() => order.push('other'));

    act(() => {
      byTestId(el, 'caption-other').click();
    });

    expect(order).toEqual(['commit', 'other']);
    expect(byTestId(el, 'caption-other').getAttribute('aria-label')).toBe(
      t('review.caption.otherLabel', { title: 'Тбилиси' }),
    );
    expect(byTestId(el, 'caption-other').getAttribute('title')).toBe(t('review.caption.other'));
  });

  // prd 3.22.8: «Скопировать» → clipboard + toast «Скопировано»
  it('copies the displayed caption and shows «Скопировано» when the copy succeeds', async () => {
    const { el, spies } = field();

    await act(async () => {
      byTestId(el, 'caption-copy').click();
      await Promise.resolve();
    });

    expect(spies.copy).toHaveBeenCalledWith(
      'Генерированная подпись про старый город и тёплый вечер 🌇',
    );
    expect(spies.onNotice).toHaveBeenCalledWith(t('review.caption.copied'));
  });

  it('copies the text being typed when the field still has focus', async () => {
    const { el, spies } = field();
    typeInto(input(el), '  Свой текст ');

    await act(async () => {
      byTestId(el, 'caption-copy').click();
      await Promise.resolve();
    });

    expect(spies.copy).toHaveBeenCalledWith('Свой текст');
  });

  it('reports the failure when the clipboard rejects', async () => {
    const copy = vi.fn<(text: string) => Promise<void>>().mockRejectedValue(new Error('denied'));
    const { el, spies } = field({ copy });

    await act(async () => {
      byTestId(el, 'caption-copy').click();
      await Promise.resolve();
    });

    expect(spies.onNotice).toHaveBeenCalledWith(t('review.caption.copyFailed'));
  });
});

/** Captions of keys `a`, `c` (both generated) and `b` (edited). */
function captionsOf(): PlanCaptions {
  const entry = (key: string, text: string, edited: boolean): PlanCaption =>
    ({ key, text, edited }) as unknown as PlanCaption;
  const entries = [
    entry('a', 'Подпись карусели a у моря 🌊', false),
    entry('b', 'Своя подпись b', true),
    entry('c', 'Подпись карусели c в горах ⛰️', false),
  ];
  return { entries, byKey: new Map(entries.map((e) => [e.key, e])) };
}

function group(copy: (text: string) => Promise<void>): HTMLElement {
  const plan = planOf([
    { id: 'a', dateFrom: may(1, 9) },
    { id: 'b', dateFrom: may(1, 12) },
    { id: 'c', dateFrom: may(1, 15) },
  ]);
  const overrides: PlanOverrides = {
    ...EMPTY_PLAN_OVERRIDES,
    carousels: { b: { excludedFromExport: true } },
  };
  const entry = reviewModel(plan, overrides, UTC_START).entries[0];
  if (entry === undefined) throw new Error('no day group');
  return render(
    createElement(GroupView, {
      entry,
      look: 'natural',
      format: '4:5',
      captions: captionsOf(),
      copyCaption: copy,
      suspects: [],
      editingKey: null,
      onEdit: () => undefined,
      renderEditor: () => null,
      onOpenSlide: () => undefined,
      onOpenSuspect: () => undefined,
      onAdd: () => undefined,
      onMove: () => undefined,
    }),
  );
}

function rowInput(el: HTMLElement, key: string): HTMLInputElement {
  const row = el.querySelector(`[data-testid="carousel-row"][data-key="${key}"]`);
  if (row === null) throw new Error(`no row ${key}`);
  return byTestId<HTMLInputElement>(row, 'caption-input');
}

describe('GroupView caption rows', () => {
  // prd 3.22.8: one caption per carousel, «Не сохраняется» ones included
  it('shows each row its plan caption when one row is excluded from saving', () => {
    const el = group(vi.fn<(text: string) => Promise<void>>());

    expect(['a', 'b', 'c'].map((key) => rowInput(el, key).value)).toEqual([
      'Подпись карусели a у моря 🌊',
      'Своя подпись b',
      'Подпись карусели c в горах ⛰️',
    ]);
    expect(rowInput(el, 'b').dataset['edited']).toBe('true');
  });

  it('writes the edit through the overrides builder when the debounce ends', () => {
    vi.useFakeTimers();
    const setOverrides = vi.fn<(updater: (o: PlanOverrides) => PlanOverrides) => void>();
    appStore.setState({ setOverrides });
    const el = group(vi.fn<(text: string) => Promise<void>>());

    typeInto(rowInput(el, 'c'), 'Свой текст');
    advance(CAPTION_EDIT_DEBOUNCE_MS);

    const updater = setOverrides.mock.calls[0]?.[0];
    expect(updater?.(EMPTY_PLAN_OVERRIDES).carousels['c']?.caption).toEqual({ text: 'Свой текст' });
  });

  it('asks for variant + 1 when «Другой вариант» of a row is clicked', () => {
    const setOverrides = vi.fn<(updater: (o: PlanOverrides) => PlanOverrides) => void>();
    appStore.setState({ setOverrides });
    const el = group(vi.fn<(text: string) => Promise<void>>());
    const row = el.querySelector('[data-testid="carousel-row"][data-key="a"]');

    act(() => {
      if (row !== null) byTestId(row, 'caption-other').click();
    });

    const updater = setOverrides.mock.calls[0]?.[0];
    expect(updater?.(EMPTY_PLAN_OVERRIDES).carousels['a']?.caption).toEqual({ variant: 1 });
  });

  // prd 3.22.8: toast «Скопировано»
  it('shows the «Скопировано» toast when a caption is copied', async () => {
    const el = group(vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined));
    const row = el.querySelector('[data-testid="carousel-row"][data-key="a"]');

    await act(async () => {
      if (row !== null) byTestId(row, 'caption-copy').click();
      await Promise.resolve();
    });

    expect(el.querySelector('[role="status"]')?.textContent).toBe(t('review.caption.copied'));
  });
});

describe('GroupView caption toast', () => {
  it('hides the «Скопировано» toast when its 2 s pass', async () => {
    vi.useFakeTimers();
    const el = group(vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined));
    const row = el.querySelector('[data-testid="carousel-row"][data-key="a"]');
    await act(async () => {
      if (row !== null) byTestId(row, 'caption-copy').click();
      await Promise.resolve();
    });

    advance(TOAST_DURATION_MS);

    expect(el.querySelector('[role="status"]')?.textContent).toBe('');
  });

  // T66: a repeated «Скопировать» keeps the toast for 2 s after the last copy
  it('restarts the 2 s when the caption is copied again', async () => {
    vi.useFakeTimers();
    const el = group(vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined));
    const copyButton = (): HTMLElement => {
      const row = el.querySelector('[data-testid="carousel-row"][data-key="a"]');
      if (row === null) throw new Error('no row a');
      return byTestId(row, 'caption-copy');
    };
    const copy = async (): Promise<void> => {
      await act(async () => {
        copyButton().click();
        await Promise.resolve();
      });
    };
    await copy();
    advance(TOAST_DURATION_MS - 500);

    await copy();
    advance(TOAST_DURATION_MS - 1);
    const stillShown = el.querySelector('[role="status"]')?.textContent;
    advance(1);

    expect(stillShown).toBe(t('review.caption.copied'));
    expect(el.querySelector('[role="status"]')?.textContent).toBe('');
  });
});

describe('CaptionField on a phone viewport', () => {
  afterEach(async () => {
    await page.viewport(414, 896);
  });

  // prd 3.22.6.9: the caption row with «Скопировать» fits from 360 px
  it('keeps the row inside a 360 px screen when the caption is long', async () => {
    await page.viewport(360, 667);
    const el = render(
      createElement(
        'div',
        { className: 'px-4' },
        createElement(CaptionField, {
          title: 'Тбилиси',
          text: 'Очень длинная подпись к карусели, которая точно не помещается в одну строку экрана 🌇',
          edited: false,
          onCommit: () => undefined,
          onOtherVariant: () => undefined,
          onNotice: () => undefined,
        }),
      ),
    );

    const copy = byTestId(el, 'caption-copy').getBoundingClientRect();
    expect(copy.right).toBeLessThanOrEqual(360 - 16);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(360);
  });
});
