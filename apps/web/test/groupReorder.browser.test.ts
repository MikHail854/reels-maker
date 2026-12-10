/**
 * Reordering the carousels of a day group (prd 3.22.6.6): Alt+↑/↓ on the drag handle moves the
 * row and keeps the keyboard focus on its handle; a pointer drag (pointerdown → pointermove →
 * pointerup on the handle) moves it via `onMove` and leaves no row dragging; a lost pointer
 * capture cancels the drag. Rows have no slides, so no thumbnail is decoded.
 *
 * Pointer input here is synthetic (`PointerEvent`s dispatched on the handle, no real pointer
 * capture); real pointer input is covered by the T66 e2e.
 */
import type { Carousel, Look, SlideFormat } from '@trip-pack/core';
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';

import { t } from '../src/app/i18n/ru';
import { GroupView } from '../src/review/GroupView';
import type { EntryModel, RowModel } from '../src/review/layout';
import { moved } from '../src/review/reorder';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  host?.remove();
  root = null;
  host = null;
});

const EMPTY_CAROUSEL = { coverId: '', slides: [], coverOptions: [] } as unknown as Carousel;

function rowOf(key: string): RowModel {
  return { key, title: key, number: null, excluded: false, carousel: EMPTY_CAROUSEL };
}

function entryOf(rows: ReadonlyArray<RowModel>): EntryModel {
  return {
    key: 'day:1',
    kind: 'day',
    dayIndex: 1,
    label: 'День 1 · 1 мая',
    title: 'День 1',
    hasPlace: false,
    rows,
    chapterIds: rows.map((r) => r.key),
    photoCount: 0,
  };
}

type Move = readonly [string, number | null];

/** Group with rows a, b, c whose `onMove` applies the move, as the review screen does. */
function Harness({ moves }: { moves: Move[] }) {
  const [rows, setRows] = useState<ReadonlyArray<RowModel>>(['a', 'b', 'c'].map(rowOf));
  return createElement(GroupView, {
    entry: entryOf(rows),
    look: 'natural' as Look,
    format: '4:5' as SlideFormat,
    suspects: [],
    editingKey: null,
    onEdit: () => undefined,
    renderEditor: () => null,
    onOpenSlide: () => undefined,
    onOpenSuspect: () => undefined,
    onAdd: () => undefined,
    onSave: () => undefined,
    onMove: (key, to) => {
      moves.push([key, to]);
      if (to === null) return;
      setRows((list) =>
        moved(
          list,
          list.findIndex((r) => r.key === key),
          to,
        ),
      );
    },
  });
}

function mount(): { el: HTMLElement; moves: Move[] } {
  const moves: Move[] = [];
  const el = document.createElement('div');
  document.body.append(el);
  host = el;
  const r = createRoot(el);
  root = r;
  act(() => {
    r.render(createElement(Harness, { moves }));
  });
  return { el, moves };
}

function rowKeys(el: HTMLElement): string[] {
  return [...el.querySelectorAll<HTMLElement>('[data-testid="carousel-row"]')].map(
    (row) => row.dataset['key'] ?? '',
  );
}

function rowEl(el: HTMLElement, key: string): HTMLElement {
  const row = el.querySelector<HTMLElement>(`[data-testid="carousel-row"][data-key="${key}"]`);
  if (row === null) throw new Error(`no row ${key}`);
  return row;
}

function handleOf(el: HTMLElement, key: string): HTMLElement {
  const handle = rowEl(el, key).querySelector<HTMLElement>('[data-testid="row-handle"]');
  if (handle === null) throw new Error(`no handle ${key}`);
  return handle;
}

function altArrow(target: HTMLElement, key: 'ArrowUp' | 'ArrowDown'): void {
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, altKey: true, bubbles: true }));
  });
}

function pointer(target: HTMLElement, type: string, x: number, y: number): void {
  act(() => {
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        buttons: type === 'pointerup' ? 0 : 1,
        clientX: x,
        clientY: y,
      }),
    );
  });
}

/** CSS `order` of each row in DOM order ('' when no preview is shown). */
function previewOrders(el: HTMLElement): string[] {
  return [...el.querySelectorAll<HTMLElement>('[data-testid="carousel-row"]')].map(
    (row) => row.style.order,
  );
}

/** Centre of an element (viewport px). */
function centre(target: HTMLElement): { x: number; y: number } {
  const r = target.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

describe('GroupView reorder', () => {
  // prd 3.22.6.6: Alt+↓ moves the carousel within its day; focus stays on its handle
  it('moves the row down two places and keeps focus on its handle when Alt+↓ is pressed twice', () => {
    const { el, moves } = mount();
    handleOf(el, 'a').focus();

    altArrow(handleOf(el, 'a'), 'ArrowDown');
    altArrow(handleOf(el, 'a'), 'ArrowDown');

    expect(rowKeys(el)).toEqual(['b', 'c', 'a']);
    expect(moves).toEqual([
      ['a', 1],
      ['a', 2],
    ]);
    expect(document.activeElement).toBe(handleOf(el, 'a'));
  });

  // prd 3.22.6.6: Alt+↑ moves the carousel up
  it('moves the row up and keeps focus on its handle when Alt+↑ is pressed', () => {
    const { el } = mount();
    handleOf(el, 'c').focus();

    altArrow(handleOf(el, 'c'), 'ArrowUp');

    expect(rowKeys(el)).toEqual(['a', 'c', 'b']);
    expect(document.activeElement).toBe(handleOf(el, 'c'));
  });

  it('describes each handle by its row title and the Alt+arrows hint when rendered', () => {
    const { el } = mount();

    const handle = handleOf(el, 'b');
    const described = (handle.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent);

    expect(described).toEqual(['b', t('review.row.handleHint')]);
    expect(handle.getAttribute('aria-keyshortcuts')).toBe('Alt+ArrowUp Alt+ArrowDown');
  });

  it('does not move the first row when Alt+↑ is pressed on it', () => {
    const { el, moves } = mount();
    handleOf(el, 'a').focus();

    altArrow(handleOf(el, 'a'), 'ArrowUp');

    expect(rowKeys(el)).toEqual(['a', 'b', 'c']);
    expect(moves).toEqual([]);
  });

  // prd 3.22.6.6: pointer drag within the group
  it('moves the row via onMove and clears the dragging state when dragged below the last row', () => {
    const { el, moves } = mount();
    const handle = handleOf(el, 'a');
    const start = centre(handle);
    const last = rowEl(el, 'c').getBoundingClientRect();
    const dropY = last.top + last.height * 0.75;

    pointer(handle, 'pointerdown', start.x, start.y);
    pointer(handle, 'pointermove', start.x, dropY);
    const previewOrder = rowEl(el, 'a').style.order;
    const domWhileDragging = rowKeys(el);
    pointer(handle, 'pointerup', start.x, dropY);

    expect(previewOrder).toBe('2');
    expect(domWhileDragging).toEqual(['a', 'b', 'c']);
    expect(moves).toEqual([['a', 2]]);
    expect(rowKeys(el)).toEqual(['b', 'c', 'a']);
    expect(previewOrders(el)).toEqual(['', '', '']);
  });

  // prd 3.22.6.6: a drop outside the group is refused
  it('reports a refused move when the drag ends outside the list', () => {
    const { el, moves } = mount();
    const handle = handleOf(el, 'a');
    const start = centre(handle);
    const list = el.querySelector<HTMLElement>('[data-testid="carousel-rows"]');
    const outsideY = (list?.getBoundingClientRect().bottom ?? 0) + 50;

    pointer(handle, 'pointerdown', start.x, start.y);
    pointer(handle, 'pointermove', start.x, outsideY);
    const refusedClass = rowEl(el, 'a').className;
    pointer(handle, 'pointerup', start.x, outsideY);

    expect(refusedClass).toContain('grayscale');
    expect(moves).toEqual([['a', null]]);
    expect(rowKeys(el)).toEqual(['a', 'b', 'c']);
  });

  it('cancels the drag without a move when the pointer capture is lost', () => {
    const { el, moves } = mount();
    const handle = handleOf(el, 'a');
    const start = centre(handle);
    const last = rowEl(el, 'c').getBoundingClientRect();
    const dropY = last.top + last.height * 0.75;

    pointer(handle, 'pointerdown', start.x, start.y);
    pointer(handle, 'pointermove', start.x, dropY);
    pointer(handle, 'lostpointercapture', start.x, dropY);
    pointer(handle, 'pointerup', start.x, dropY);

    expect(moves).toEqual([]);
    expect(rowKeys(el)).toEqual(['a', 'b', 'c']);
    expect(rowEl(el, 'a').className).not.toContain('opacity-70');
    expect(previewOrders(el)).toEqual(['', '', '']);
  });
});
