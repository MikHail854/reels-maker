/**
 * Strip edits of a carousel row (prd 3.22.13.3–4): «×» removes a slide and the «Кадр убран» toast
 * offers «Вернуть» for 5 s; Alt+←/→ moves a tile, announces «Кадр {n} из {k}» and keeps the focus;
 * a pointer drag moves a tile (dropping at index 0 makes it the cover) while a click without
 * movement still opens the viewer; Esc cancels a drag.
 *
 * The group comes from the real read model over the core applier; the store's `setOverrides` is
 * replaced by a plain reducer (no session). Without a session the thumbnails do not load. Pointer
 * input is synthetic (no real pointer capture); real input is covered by the e2e (review.spec).
 */
import {
  applyOverrides,
  EMPTY_PLAN_OVERRIDES,
  IDENTITY_COLOR,
  type PhotoItem,
  type PlanOverrides,
  type TripPlan,
} from '@trip-pack/core';
import { act, createElement, useMemo } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import '../src/index.css'; // real strip layout (flex row, tile widths) for the drag geometry

import { t } from '../src/app/i18n/ru';
import { appStore, useApp } from '../src/app/store';
import { GroupView } from '../src/review/GroupView';
import { reviewModel } from '../src/review/layout';
import { UTC_START } from '../src/review/testPlan';
import { TOUCH_HOLD_MS } from '../src/review/stripDrop';
import type { ToastOptions } from '../src/components/ui/toastQueue';
import type { StripEdit } from '../src/review/Strip';
import { REMOVE_TAG, UNDO_TOAST_MS, useStripEdits } from '../src/review/useStripEdits';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KEY = 'ch';
const IDS = ['p1', 'p2', 'p3', 'p4'];

const initial = appStore.getState();
let root: Root | null = null;
let host: HTMLElement | null = null;

beforeEach(async () => {
  await page.viewport(1280, 800);
});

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

function photo(id: string, i: number): PhotoItem {
  return {
    id,
    kind: 'photo',
    format: 'jpeg',
    fileName: `${id}.jpg`,
    relativePath: `${id}.jpg`,
    sizeBytes: 1000,
    width: 800,
    height: 1000,
    capturedAt: 1_714_550_400_000 + i * 60_000,
    capturedAtSource: 'exif',
    tzOffsetMin: 0,
    gps: null,
    device: null,
    features: null,
  };
}

/** One chapter `ch` with `slides` (default p1…p4) on one day. */
function planOf(slides: ReadonlyArray<string>): { plan: TripPlan; items: PhotoItem[] } {
  const items = IDS.map(photo);
  const plan: TripPlan = {
    version: 1,
    seed: 1,
    look: 'natural',
    carouselSize: 4,
    format: '4:5',
    chapters: [
      {
        id: KEY,
        title: 'Рим',
        place: null,
        dateFrom: items[0]?.capturedAt ?? 0,
        dateTo: items[3]?.capturedAt ?? 0,
        itemIds: [...IDS],
        videoIds: [],
        carousel: {
          coverOptions: [],
          coverId: slides[0] ?? '',
          slides: slides.map((itemId) => ({
            itemId,
            mode: 'crop' as const,
            crop: { x: 0, y: 0, w: 1, h: 1 },
            color: IDENTITY_COLOR,
          })),
        },
        alternates: IDS.filter((id) => !slides.includes(id)),
      },
    ],
    summary: null,
    excluded: [],
    undated: [],
    suspects: [],
  };
  return { plan, items };
}

/** The group of the plan with the store's overrides applied, as the review screen renders it. */
function Harness({ slides, opened }: { slides: ReadonlyArray<string>; opened: number[] }) {
  const overrides = useApp((s) => s.overrides);
  const entry = useMemo(() => {
    const { plan, items } = planOf(slides);
    const applied = applyOverrides(plan, overrides, items).plan;
    return reviewModel(applied, overrides, UTC_START).entries[0];
  }, [overrides, slides]);
  if (entry === undefined) return null;
  return createElement(GroupView, {
    entry,
    look: 'natural',
    format: '4:5',
    captions: null,
    suspects: [],
    editingKey: null,
    onEdit: () => undefined,
    renderEditor: () => null,
    onOpenSlide: (_key, index) => {
      opened.push(index);
    },
    onOpenSuspect: () => undefined,
    onAdd: () => undefined,
    onMove: () => undefined,
  });
}

function mount(slides: ReadonlyArray<string> = IDS): { el: HTMLElement; opened: number[] } {
  appStore.setState({
    overrides: EMPTY_PLAN_OVERRIDES,
    setOverrides: (update: (o: PlanOverrides) => PlanOverrides) => {
      appStore.setState((s) => ({ overrides: update(s.overrides) }));
    },
  });
  const opened: number[] = [];
  const el = document.createElement('div');
  document.body.append(el);
  host = el;
  const r = createRoot(el);
  root = r;
  act(() => {
    r.render(createElement(Harness, { slides, opened }));
  });
  return { el, opened };
}

function stripIds(el: HTMLElement): string[] {
  return [...el.querySelectorAll<HTMLElement>('[data-testid="row-slide"]')].map(
    (tile) => tile.dataset['itemId'] ?? '',
  );
}

function tile(el: HTMLElement, id: string): HTMLElement {
  const found = el.querySelector<HTMLElement>(`[data-testid="row-slide"][data-item-id="${id}"]`);
  if (found === null) throw new Error(`no tile ${id}`);
  return found;
}

function openButton(el: HTMLElement, id: string): HTMLElement {
  const found = tile(el, id).querySelector<HTMLElement>('[data-testid="slide-open"]');
  if (found === null) throw new Error(`no open button ${id}`);
  return found;
}

function removeButton(el: HTMLElement, id: string): HTMLElement | null {
  return tile(el, id).querySelector<HTMLElement>('[data-testid="row-slide-remove"]');
}

function click(target: HTMLElement | null): void {
  act(() => {
    target?.click();
  });
}

function altArrow(target: HTMLElement, key: 'ArrowLeft' | 'ArrowRight'): void {
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, altKey: true, bubbles: true }));
  });
}

type PointerInit = {
  readonly pointerType?: string;
  readonly pointerId?: number;
  readonly buttons?: number;
};

function pointer(
  target: EventTarget,
  type: string,
  x: number,
  y: number,
  init: PointerInit = {},
): void {
  act(() => {
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: init.pointerId ?? 1,
        pointerType: init.pointerType ?? 'mouse',
        button: 0,
        buttons: init.buttons ?? (type === 'pointerup' ? 0 : 1),
        clientX: x,
        clientY: y,
      }),
    );
  });
}

function centre(target: HTMLElement): { x: number; y: number } {
  const r = target.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function toastText(el: HTMLElement): string {
  return el.querySelector('[role="status"]')?.textContent ?? '';
}

const toastAction = (el: HTMLElement): HTMLElement | null =>
  el.querySelector<HTMLElement>('[data-testid="toast-action"]');

describe('Strip remove', () => {
  // prd 3.22.13.3: × removes at once; «Вернуть» restores the strip as before
  it('restores the strip when «Вернуть» is clicked after «×»', () => {
    const { el } = mount();

    click(removeButton(el, 'p2'));
    const afterRemove = stripIds(el);
    const text = toastText(el);
    click(toastAction(el));

    expect(afterRemove).toEqual(['p1', 'p3', 'p4']);
    expect(text).toBe(`5${t('review.strip.removed')}${t('review.strip.undo')}`); // countdown first
    expect(stripIds(el)).toEqual(IDS);
    expect(appStore.getState().overrides.carousels[KEY]).toBeUndefined();
    expect(toastAction(el)).toBeNull();
    expect(document.activeElement).toBe(openButton(el, 'p2'));
  });

  // prd 3.22.13.3: focus moves to the next tile's open button, else the previous one
  it('focuses the next tile when a middle slide is removed and the previous one at the end', () => {
    const { el } = mount();

    click(removeButton(el, 'p2'));
    const afterMiddle = document.activeElement;
    click(removeButton(el, 'p4'));

    expect(afterMiddle).toBe(openButton(el, 'p3'));
    expect(document.activeElement).toBe(openButton(el, 'p3'));
  });

  it('labels «×» with the slide number', () => {
    const { el } = mount();

    expect(removeButton(el, 'p3')?.getAttribute('aria-label')).toBe(
      t('review.strip.remove', { n: 3 }),
    );
  });

  // prd 3.22.13.3: hidden at 1 slide (`removeSlide` refuses)
  it('hides «×» when the carousel has one slide', () => {
    const { el } = mount(['p1']);

    expect(removeButton(el, 'p1')).toBeNull();
  });

  // owner 2026-12-10: the dark theme's legacy remap of `white` made the glyph near-black
  it('draws a white «×» on a dark circle in both themes', () => {
    const colours = (['light', 'dark'] as const).map((theme) => {
      document.documentElement.dataset['theme'] = theme;
      const { el } = mount();
      const circle = removeButton(el, 'p1')?.querySelector('span');
      const style = circle === null || circle === undefined ? null : getComputedStyle(circle);
      const result = [style?.color, style?.backgroundColor];
      act(() => {
        root?.unmount();
      });
      host?.remove();
      root = null;
      host = null;
      return result;
    });
    delete document.documentElement.dataset['theme'];

    expect(colours).toEqual([
      ['rgb(255, 255, 255)', 'oklab(0 0 0 / 0.7)'],
      ['rgb(255, 255, 255)', 'oklab(0 0 0 / 0.7)'],
    ]);
  });

  // prd 3.22.13.3: the toast stays 5 s
  it('hides the undo toast when 5 s pass', () => {
    vi.useFakeTimers();
    const { el } = mount();
    click(removeButton(el, 'p2'));

    act(() => {
      vi.advanceTimersByTime(UNDO_TOAST_MS - 1);
    });
    const before = toastAction(el);
    act(() => {
      vi.advanceTimersByTime(1);
    });

    expect(UNDO_TOAST_MS).toBe(5000);
    expect(before).not.toBeNull();
    expect(toastAction(el)).toBeNull();
  });

  // prd 3.22.13.3: a newer removal replaces the toast; only the last one is undoable
  it('undoes only the last removal when two slides are removed', () => {
    const { el } = mount();

    click(removeButton(el, 'p1'));
    click(removeButton(el, 'p3'));
    const toasts = el.querySelectorAll('[data-testid="toast-action"]').length;
    click(toastAction(el));

    expect(toasts).toBe(1);
    expect(stripIds(el)).toEqual(['p2', 'p3', 'p4']);
    expect(toastAction(el)).toBeNull();
  });
});

/**
 * Mounts the strip over a store fake with a history (prd 3.24.1): every changing
 * `setOverrides` records a step (new `lastStepId`); `undo` (a spy) restores the previous step.
 */
function mountWithHistory(): { el: HTMLElement; undo: ReturnType<typeof vi.fn> } {
  const { el } = mount();
  const past: { overrides: PlanOverrides; id: number | null }[] = [];
  let nextId = 1;
  const undo = vi.fn(() => {
    const top = past.pop();
    if (top === undefined) return;
    appStore.setState({ overrides: top.overrides, lastStepId: top.id, canUndo: past.length > 0 });
  });
  act(() => {
    appStore.setState({
      setOverrides: (update: (o: PlanOverrides) => PlanOverrides) => {
        const { overrides, lastStepId } = appStore.getState();
        const next = update(overrides);
        if (next === overrides) return;
        past.push({ overrides, id: lastStepId });
        appStore.setState({ overrides: next, lastStepId: nextId++, canUndo: true });
      },
      undo,
    });
  });
  return { el, undo };
}

describe('Strip remove with the edit history', () => {
  // prd 3.24.1.7: «Вернуть» = undo() while the removal is still the latest step
  it('calls undo when «Вернуть» is clicked right after «×»', () => {
    const { el, undo } = mountWithHistory();

    click(removeButton(el, 'p2'));
    click(toastAction(el));

    expect(undo).toHaveBeenCalledTimes(1);
    expect(stripIds(el)).toEqual(IDS);
    expect(appStore.getState().lastStepId).toBeNull(); // no new step recorded
    expect(document.activeElement).toBe(openButton(el, 'p2'));
  });

  // prd 3.24.1.7: other edits after the removal → restoreCarousel, recorded as a new step
  it('restores the carousel as a new step when another edit follows «×»', () => {
    const { el, undo } = mountWithHistory();
    click(removeButton(el, 'p2'));
    altArrow(openButton(el, 'p3'), 'ArrowRight');
    const stepAfterMove = appStore.getState().lastStepId;

    click(toastAction(el));

    expect(undo).not.toHaveBeenCalled();
    expect(stripIds(el)).toEqual(IDS);
    expect(appStore.getState().lastStepId).not.toBe(stepAfterMove);
    expect(appStore.getState().lastStepId).not.toBeNull();
  });
});

describe('Strip keyboard reorder', () => {
  // prd 3.22.13.4: Alt+→ moves by one, announces «Кадр {n} из {k}», the button keeps focus
  it('moves the tile right, announces it and keeps focus when Alt+→ is pressed', () => {
    const { el } = mount();
    openButton(el, 'p1').focus();

    altArrow(openButton(el, 'p1'), 'ArrowRight');

    expect(stripIds(el)).toEqual(['p2', 'p1', 'p3', 'p4']);
    expect(el.querySelector('[data-testid="strip-announce"]')?.textContent).toBe(
      t('review.strip.moved', { n: 2, k: 4 }),
    );
    expect(document.activeElement).toBe(openButton(el, 'p1'));
  });

  // prd 3.22.13.4 + 2.3: moving to index 0 makes the photo the cover
  it('makes the tile the cover when Alt+← moves it to the first place', () => {
    const { el } = mount();

    altArrow(openButton(el, 'p2'), 'ArrowLeft');

    expect(stripIds(el)).toEqual(['p2', 'p1', 'p3', 'p4']);
    expect(appStore.getState().overrides.carousels[KEY]?.coverId).toBe('p2');
  });

  it('does not move the first tile when Alt+← is pressed on it', () => {
    const { el } = mount();

    altArrow(openButton(el, 'p1'), 'ArrowLeft');

    expect(stripIds(el)).toEqual(IDS);
  });
});

describe('Strip pointer reorder', () => {
  // prd 3.22.13.4: a click without movement still opens the viewer
  it('opens the viewer when the tile is clicked without moving', () => {
    const { el, opened } = mount();
    const button = openButton(el, 'p3');
    const at = centre(button);

    pointer(button, 'pointerdown', at.x, at.y);
    pointer(button, 'pointermove', at.x + 3, at.y);
    pointer(button, 'pointerup', at.x + 3, at.y);
    click(button);

    expect(opened).toEqual([2]);
    expect(stripIds(el)).toEqual(IDS);
  });

  // prd 3.22.13.4: drag the 3rd tile to the 1st place → it becomes the cover; no viewer opens
  it('moves the third tile first and swallows the click when it is dragged left', () => {
    const { el, opened } = mount();
    const button = openButton(el, 'p3');
    const from = centre(button);
    const to = centre(openButton(el, 'p1')).x - 30;

    pointer(button, 'pointerdown', from.x, from.y);
    pointer(button, 'pointermove', from.x - 10, from.y);
    pointer(button, 'pointermove', to, from.y);
    const shifted = tile(el, 'p1').style.transform;
    pointer(button, 'pointerup', to, from.y);
    click(button);

    expect(shifted).not.toBe('translateX(0px)');
    expect(stripIds(el)).toEqual(['p3', 'p1', 'p2', 'p4']);
    expect(appStore.getState().overrides.carousels[KEY]?.coverId).toBe('p3');
    expect(opened).toEqual([]);
    expect(tile(el, 'p3').style.transform).toBe('');
  });

  // prd 3.22.13.4: Esc cancels the drag (no change)
  it('keeps the order when Esc is pressed during a drag', () => {
    const { el } = mount();
    const button = openButton(el, 'p3');
    const from = centre(button);
    const to = centre(openButton(el, 'p1')).x - 30;

    pointer(button, 'pointerdown', from.x, from.y);
    pointer(button, 'pointermove', to, from.y);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    pointer(button, 'pointerup', to, from.y);

    expect(stripIds(el)).toEqual(IDS);
    expect(el.querySelector('[data-testid="row-strip"]')?.getAttribute('data-dragging')).toBe(
      'false',
    );
  });

  // prd 3.22.13.4: «×» is not a drag source
  it('does not start a drag when the press begins on «×»', () => {
    const { el } = mount();
    const remove = removeButton(el, 'p3');
    if (remove === null) throw new Error('no ×');
    const from = centre(remove);

    pointer(remove, 'pointerdown', from.x, from.y);
    pointer(remove, 'pointermove', from.x - 200, from.y);
    const dragging = el.querySelector('[data-testid="row-strip"]')?.getAttribute('data-dragging');
    pointer(remove, 'pointerup', from.x - 200, from.y);

    expect(dragging).toBe('false');
    expect(stripIds(el)).toEqual(IDS);
  });
});

describe('Strip pointer edge cases', () => {
  const strip = (el: HTMLElement): string | null | undefined =>
    el.querySelector('[data-testid="row-strip"]')?.getAttribute('data-dragging');

  // prd 3.22.13.4: touch drag after a 400 ms hold; the inner button's capture hand-off and other
  // pointers' cancels do not end it
  it('moves the third tile first when it is held 400 ms by touch and dragged left', () => {
    vi.useFakeTimers();
    const { el, opened } = mount();
    const button = openButton(el, 'p3');
    const from = centre(button);
    const to = centre(openButton(el, 'p1')).x - 30;
    const touch = { pointerType: 'touch' };

    pointer(button, 'pointerdown', from.x, from.y, touch);
    act(() => {
      vi.advanceTimersByTime(TOUCH_HOLD_MS - 1);
    });
    const beforeHold = strip(el);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    pointer(button, 'lostpointercapture', from.x, from.y, touch);
    pointer(button, 'pointercancel', from.x, from.y, { pointerType: 'touch', pointerId: 2 });
    pointer(button, 'pointermove', to, from.y, touch);
    const during = strip(el);
    pointer(button, 'pointerup', to, from.y, touch);
    click(button);

    expect([beforeHold, during]).toEqual(['false', 'true']);
    expect(stripIds(el)).toEqual(['p3', 'p1', 'p2', 'p4']);
    expect(opened).toEqual([]);
  });

  // prd 3.22.13.4: a touch swipe (> 8 px before 400 ms) scrolls, never drags
  it('does not drag when the touch moves before the hold ends', () => {
    vi.useFakeTimers();
    const { el } = mount();
    const button = openButton(el, 'p3');
    const from = centre(button);
    const touch = { pointerType: 'touch' };

    pointer(button, 'pointerdown', from.x, from.y, touch);
    pointer(button, 'pointermove', from.x - 20, from.y, touch);
    act(() => {
      vi.advanceTimersByTime(TOUCH_HOLD_MS);
    });

    expect(strip(el)).toBe('false');
  });

  it('does not start a drag when the mouse button was released outside the tile', () => {
    const { el } = mount();
    const button = openButton(el, 'p3');
    const from = centre(button);

    pointer(button, 'pointerdown', from.x, from.y);
    pointer(window, 'pointerup', from.x, from.y - 300);
    pointer(button, 'pointermove', from.x - 100, from.y, { buttons: 0 });
    const afterWindowUp = strip(el);
    pointer(button, 'pointerdown', from.x, from.y);
    pointer(button, 'pointermove', from.x - 100, from.y, { buttons: 0 });

    expect([afterWindowUp, strip(el)]).toEqual(['false', 'false']);
    expect(stripIds(el)).toEqual(IDS);
  });

  it('cancels the drag when the tile loses its own pointer capture', () => {
    const { el } = mount();
    const button = openButton(el, 'p3');
    const from = centre(button);

    pointer(button, 'pointerdown', from.x, from.y);
    pointer(button, 'pointermove', from.x - 100, from.y);
    pointer(tile(el, 'p3'), 'lostpointercapture', from.x - 100, from.y);
    pointer(button, 'pointerup', from.x - 100, from.y);

    expect(strip(el)).toBe('false');
    expect(stripIds(el)).toEqual(IDS);
  });
});

describe('Strip keyboard from «×»', () => {
  it('does not move the tile when Alt+→ is pressed on «×»', () => {
    const { el } = mount();
    const remove = removeButton(el, 'p1');
    if (remove === null) throw new Error('no ×');

    altArrow(remove, 'ArrowRight');

    expect(stripIds(el)).toEqual(IDS);
  });
});

describe('Strip undo while saving', () => {
  type Pushed = { text: string; options?: ToastOptions };

  /** Renders `useStripEdits` alone; `state.saving` is read on every render. */
  function edits(state: { saving: boolean }) {
    const pushed: Pushed[] = [];
    const dropped: string[] = [];
    let edit: StripEdit | null = null;
    const toasts = {
      push: (text: string, options?: ToastOptions) => {
        pushed.push(options === undefined ? { text } : { text, options });
      },
      drop: (tag: string) => {
        dropped.push(tag);
      },
    };
    function Probe() {
      const { editFor } = useStripEdits(toasts, () => state.saving);
      const { plan, items } = planOf(IDS);
      const overrides = useApp((st) => st.overrides);
      const entry = reviewModel(applyOverrides(plan, overrides, items).plan, overrides, UTC_START)
        .entries[0];
      const row = entry?.rows[0];
      edit = row === undefined ? null : editFor(row);
      return null;
    }
    mountProbe(Probe);
    return { pushed, dropped, edit: () => edit };
  }

  function mountProbe(Probe: () => null): void {
    appStore.setState({
      overrides: EMPTY_PLAN_OVERRIDES,
      setOverrides: (update: (o: PlanOverrides) => PlanOverrides) => {
        appStore.setState((st) => ({ overrides: update(st.overrides) }));
      },
    });
    const el = document.createElement('div');
    document.body.append(el);
    host = el;
    const r = createRoot(el);
    root = r;
    act(() => {
      r.render(createElement(Probe));
    });
  }

  // prd 3.22.13.4: no strip edits while the carousel is being saved
  it('drops the undo toast and ignores «Вернуть» when the carousel starts saving', () => {
    const state = { saving: false };
    const probe = edits(state);
    let removed = false;
    act(() => {
      removed = probe.edit()?.onRemove('p2') ?? false;
    });
    const afterRemove = appStore.getState().overrides;

    state.saving = true;
    act(() => {
      appStore.setState({ overrides: { ...afterRemove } }); // any re-render
    });
    act(() => {
      probe.pushed[0]?.options?.action?.onClick();
    });

    expect(removed).toBe(true);
    expect(probe.dropped).toEqual([REMOVE_TAG]);
    expect(appStore.getState().overrides.carousels[KEY]).toEqual(afterRemove.carousels[KEY]);
  });
});
