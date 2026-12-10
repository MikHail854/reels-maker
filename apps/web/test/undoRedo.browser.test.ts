/**
 * Undo / redo controls (prd 3.24.1.5–1.6): «Отменить» / «Повторить» icon buttons with the shortcut
 * in the label, disabled when not possible (no step, a save runs, no session); Ctrl/⌘+Z, Ctrl/⌘+
 * Shift+Z and Ctrl+Y on the document, ignored in text fields, while an overlay is open and for
 * events already handled; a polite live region announces the result; the focus stays put.
 *
 * The store's `undo` / `redo` are spies over a fake session; the history itself is covered by
 * `src/app/store.test.ts` and the e2e (review.spec).
 */
import { AppError } from '@trip-pack/core';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { t } from '../src/app/i18n/ru';
import { appStore } from '../src/app/store';
import { isMacPlatform } from '../src/app/useUndoShortcuts';
import { UndoRedoButtons } from '../src/components/UndoRedoButtons';
import type { TripSession } from '../src/pipeline/session';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const initial = appStore.getState();
let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  host?.remove();
  document.querySelectorAll('[data-test-extra]').forEach((el) => {
    el.remove();
  });
  root = null;
  host = null;
  appStore.setState(initial, true);
});

type Flags = { canUndo?: boolean; canRedo?: boolean; exporting?: boolean; session?: boolean };

function mount(flags: Flags = {}) {
  const undo = vi.fn();
  const redo = vi.fn();
  appStore.setState({
    session: flags.session === false ? null : ({} as TripSession),
    canUndo: flags.canUndo ?? true,
    canRedo: flags.canRedo ?? true,
    exporting: flags.exporting ?? false,
    undo,
    redo,
  });
  const el = document.createElement('div');
  document.body.append(el);
  host = el;
  const r = createRoot(el);
  root = r;
  act(() => {
    r.render(createElement(UndoRedoButtons));
  });
  const button = (id: string): HTMLButtonElement => {
    const found = el.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
    if (found === null) throw new Error(`no ${id}`);
    return found;
  };
  return {
    undo,
    redo,
    undoButton: button('history-undo'),
    redoButton: button('history-redo'),
    announce: () => el.querySelector('[data-testid="history-announce"]')?.textContent ?? '',
  };
}

/** Dispatches a keydown on `target` (default: the body); returns the event. */
function key(init: KeyboardEventInit, target: EventTarget = document.body): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

const CTRL_Z: KeyboardEventInit = { key: 'z', code: 'KeyZ', ctrlKey: true };

/** Appends an extra element to the body (removed after the test). */
function extra<K extends keyof HTMLElementTagNameMap>(tag: K): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.dataset['testExtra'] = '';
  document.body.append(el);
  return el;
}

describe('UndoRedoButtons', () => {
  // prd 3.24.1.6: labels as aria-label + title with the shortcut (⌘ on macOS)
  it('labels the buttons with the shortcut', () => {
    const { undoButton, redoButton } = mount();
    const keys = isMacPlatform() ? '⌘' : 'Ctrl';

    expect(undoButton.getAttribute('aria-label')).toBe(`Отменить (${keys}+Z)`);
    expect(undoButton.title).toBe(t('review.undo', { keys }));
    expect(redoButton.getAttribute('aria-label')).toBe(`Повторить (${keys}+Shift+Z)`);
  });

  it('enables both buttons when undo and redo are possible', () => {
    const { undoButton, redoButton } = mount();

    expect(undoButton.getAttribute('aria-disabled')).toBeNull();
    expect(redoButton.getAttribute('aria-disabled')).toBeNull();
  });

  // prd 3.24.1.6: disabled when not possible
  it('disables a button when its step does not exist and ignores its click', () => {
    const { undo, undoButton, redoButton } = mount({ canUndo: false });

    act(() => {
      undoButton.click();
    });

    expect(undoButton.getAttribute('aria-disabled')).toBe('true');
    expect(redoButton.getAttribute('aria-disabled')).toBeNull();
    expect(undo).not.toHaveBeenCalled();
  });

  // prd 3.24.1.5: no-ops while a save runs
  it('disables both buttons and ignores Ctrl+Z when a save runs', () => {
    const { undo, undoButton, redoButton } = mount({ exporting: true });

    key(CTRL_Z);

    expect(undoButton.getAttribute('aria-disabled')).toBe('true');
    expect(redoButton.getAttribute('aria-disabled')).toBe('true');
    expect(undo).not.toHaveBeenCalled();
  });

  // prd 3.24.1.5: no-ops without a session
  it('disables both buttons when no session exists', () => {
    const { undoButton, redoButton } = mount({ session: false });

    expect(undoButton.getAttribute('aria-disabled')).toBe('true');
    expect(redoButton.getAttribute('aria-disabled')).toBe('true');
  });

  // prd 3.24.1.6: live region + focus stays where it was
  it('undoes, announces it and keeps the focus when «Отменить» is clicked', () => {
    const { undo, undoButton, announce } = mount();
    undoButton.focus();

    act(() => {
      undoButton.click();
    });

    expect(undo).toHaveBeenCalledTimes(1);
    expect(announce()).toBe(t('review.undone'));
    expect(document.activeElement).toBe(undoButton);
  });

  it('keeps the focus on «Отменить» when the last step is undone', () => {
    const { undo, undoButton } = mount();
    undo.mockImplementation(() => {
      appStore.setState({ canUndo: false });
    });
    undoButton.focus();

    act(() => {
      undoButton.click();
    });

    expect(undoButton.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(undoButton);
  });

  it('redoes and announces it when «Повторить» is clicked', () => {
    const { redo, redoButton, announce } = mount();

    act(() => {
      redoButton.click();
    });

    expect(redo).toHaveBeenCalledTimes(1);
    expect(announce()).toBe(t('review.redone'));
  });

  it('announces nothing when the restore fails', () => {
    const { undo, undoButton, announce } = mount();
    undo.mockImplementation(() => {
      appStore.setState({ error: new AppError('E_INTERNAL', 'history restore') });
    });

    act(() => {
      undoButton.click();
    });

    expect(announce()).toBe('');
  });
});

describe('useUndoShortcuts', () => {
  // prd 3.24.1.6: Ctrl/⌘+Z = undo (document level), preventDefault when handled
  it('undoes and prevents the default when Ctrl+Z is pressed on the page', () => {
    const { undo, redo, announce } = mount();

    const event = key(CTRL_Z);

    expect(undo).toHaveBeenCalledTimes(1);
    expect(redo).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
    expect(announce()).toBe(t('review.undone'));
  });

  it('undoes when ⌘+Z is pressed', () => {
    const { undo } = mount();

    key({ key: 'z', code: 'KeyZ', metaKey: true });

    expect(undo).toHaveBeenCalledTimes(1);
  });

  // prd 3.24.1.6: Ctrl/⌘+Shift+Z and Ctrl+Y = redo
  it('redoes when Ctrl+Shift+Z or Ctrl+Y is pressed', () => {
    const { undo, redo } = mount();

    key({ key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true });
    key({ key: 'y', code: 'KeyY', ctrlKey: true });

    expect(redo).toHaveBeenCalledTimes(2);
    expect(undo).not.toHaveBeenCalled();
  });

  // prd 3.24.1.6: native text undo wins in input / textarea / contenteditable
  it('ignores Ctrl+Z when the focus is in an input, a textarea or a contenteditable', () => {
    const { undo } = mount();
    const input = extra('input');
    const area = extra('textarea');
    const editable = extra('div');
    editable.contentEditable = 'true';

    const events = [input, area, editable].map((target) => key(CTRL_Z, target));

    expect(undo).not.toHaveBeenCalled();
    expect(events.map((e) => e.defaultPrevented)).toEqual([false, false, false]);
  });

  // prd 3.24.1.6: ignored while a dialog / popover / drawer / viewer is open
  it('ignores Ctrl+Z when an overlay is open', () => {
    const { undo } = mount();
    const dialog = extra('div');
    dialog.setAttribute('role', 'dialog');

    const event = key(CTRL_Z);

    expect(undo).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('ignores Ctrl+Z when another handler prevented it', () => {
    const { undo } = mount();
    const button = extra('button');
    button.addEventListener('keydown', (e) => {
      e.preventDefault();
    });

    key(CTRL_Z, button);

    expect(undo).not.toHaveBeenCalled();
  });

  it('stops listening when unmounted', () => {
    const { undo } = mount();
    act(() => {
      root?.unmount();
    });
    root = null;

    key(CTRL_Z);

    expect(undo).not.toHaveBeenCalled();
  });
});
