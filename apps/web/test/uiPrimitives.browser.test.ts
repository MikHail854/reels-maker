/**
 * Design primitives (T56, prd 3.22.1–3.22.2): Dialog / Popover keyboard behaviour (Esc closes,
 * Tab is trapped, focus returns to the opener), Segmented / Stepper / Toast semantics and the
 * header theme toggle.
 */
import { act, createElement, type ReactNode, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { t } from '../src/app/i18n/ru';
import { THEME_STORAGE_KEY } from '../src/app/theme';
import { AppHeader } from '../src/components/AppHeader';
import { Button } from '../src/components/ui/Button';
import { Dialog } from '../src/components/ui/Dialog';
import { Popover } from '../src/components/ui/Popover';
import { Segmented } from '../src/components/ui/Segmented';
import { Stepper } from '../src/components/ui/Stepper';
import { Toast } from '../src/components/ui/Toast';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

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

function byTestId<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.querySelector<T>(`[data-testid="${id}"]`);
  if (el === null) throw new Error(`missing [data-testid="${id}"]`);
  return el;
}

function press(target: Element, key: string, shiftKey = false): void {
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }));
  });
}

function click(target: HTMLElement): void {
  act(() => {
    target.click();
  });
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.useRealTimers();
});

function DialogHarness() {
  const [open, setOpen] = useState(false);
  return createElement(
    'div',
    null,
    createElement(
      'button',
      { type: 'button', onClick: () => setOpen(true), 'data-testid': 'opener' },
      'Open',
    ),
    createElement(Dialog, {
      open,
      onClose: () => setOpen(false),
      title: 'Настройки',
      testId: 'dialog',
      footer: createElement(Button, { variant: 'primary', id: 'dialog-ok' }, 'OK'),
      children: createElement('input', { 'aria-label': 'name' }),
    }),
  );
}

function lastButton(): HTMLElement {
  return document.getElementById('dialog-ok') as HTMLElement;
}

function openDialog(): HTMLElement {
  render(createElement(DialogHarness));
  const opener = byTestId('opener');
  opener.focus();
  click(opener);
  return byTestId('dialog');
}

describe('Dialog', () => {
  it('moves focus inside and names itself by the title when opened', () => {
    const dialog = openDialog();

    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const labelId = dialog.getAttribute('aria-labelledby') ?? '';
    expect(document.getElementById(labelId)?.textContent).toBe('Настройки');
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('closes and returns focus to the opener when Esc is pressed', () => {
    const dialog = openDialog();

    press(dialog, 'Escape');

    expect(document.querySelector('[data-testid="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(byTestId('opener'));
  });

  it('cycles focus to the first control when Tab is pressed on the last one', () => {
    const dialog = openDialog();
    const last = lastButton();
    last.focus();

    press(last, 'Tab');

    expect(document.activeElement).toBe(
      dialog.querySelector(`[aria-label="${t('dialog.close')}"]`),
    );
  });

  it('cycles focus to the last control when Shift+Tab is pressed on the first one', () => {
    const dialog = openDialog();
    const first = dialog.querySelector<HTMLElement>(`[aria-label="${t('dialog.close')}"]`);
    first?.focus();

    press(first as HTMLElement, 'Tab', true);

    expect(document.activeElement).toBe(lastButton());
  });

  it('closes when the close button is pressed', () => {
    const dialog = openDialog();

    click(dialog.querySelector<HTMLElement>(`[aria-label="${t('dialog.close')}"]`) as HTMLElement);

    expect(document.querySelector('[data-testid="dialog"]')).toBeNull();
  });
});

function PopoverHarness() {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return createElement(
    'div',
    null,
    createElement(
      'button',
      { ref: anchor, type: 'button', onClick: () => setOpen(true), 'data-testid': 'anchor' },
      'Menu',
    ),
    createElement(Popover, {
      open,
      onClose: () => setOpen(false),
      anchorRef: anchor,
      label: 'Меню',
      testId: 'popover',
      children: [
        createElement('button', { key: 'a', type: 'button', 'data-testid': 'p1' }, 'A'),
        createElement('button', { key: 'b', type: 'button', 'data-testid': 'p2' }, 'B'),
      ],
    }),
  );
}

function openPopover(): HTMLElement {
  render(createElement(PopoverHarness));
  const anchor = byTestId('anchor');
  anchor.focus();
  click(anchor);
  return byTestId('popover');
}

describe('Popover', () => {
  it('places the panel below the anchor and focuses its first control when opened', () => {
    const panel = openPopover();
    const anchorRect = byTestId('anchor').getBoundingClientRect();

    expect(panel.getBoundingClientRect().top).toBeGreaterThanOrEqual(anchorRect.bottom);
    expect(document.activeElement).toBe(byTestId('p1'));
  });

  it('closes and returns focus to the anchor when Esc is pressed', () => {
    const panel = openPopover();

    press(panel, 'Escape');

    expect(document.querySelector('[data-testid="popover"]')).toBeNull();
    expect(document.activeElement).toBe(byTestId('anchor'));
  });

  it('closes when the outside overlay is clicked', () => {
    openPopover();

    act(() => {
      byTestId('popover-overlay').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });

    expect(document.querySelector('[data-testid="popover"]')).toBeNull();
  });

  it('cycles focus inside the panel when Tab is pressed on the last control', () => {
    openPopover();
    const last = byTestId('p2');
    last.focus();

    press(last, 'Tab');

    expect(document.activeElement).toBe(byTestId('p1'));
  });

  it('closes only the popover when Esc is pressed in a popover inside a dialog', () => {
    function Nested() {
      const [popover, setPopover] = useState(true);
      const anchor = useRef<HTMLButtonElement>(null);
      return createElement(Dialog, {
        open: true,
        onClose: () => undefined,
        title: 'D',
        testId: 'outer',
        children: [
          createElement('button', { key: 'a', ref: anchor, type: 'button' }, 'anchor'),
          createElement(Popover, {
            key: 'p',
            open: popover,
            onClose: () => setPopover(false),
            anchorRef: anchor,
            label: 'P',
            testId: 'inner',
            children: createElement('button', { type: 'button' }, 'x'),
          }),
        ],
      });
    }
    render(createElement(Nested));

    press(byTestId('inner'), 'Escape');

    expect(document.querySelector('[data-testid="inner"]')).toBeNull();
    expect(document.querySelector('[data-testid="outer"]')).not.toBeNull();
  });
});

describe('Segmented', () => {
  it('marks the selected option pressed and reports a new choice when clicked', () => {
    const onChange = vi.fn();
    const el = render(
      createElement(Segmented, {
        label: 'Формат',
        value: 'a',
        onChange,
        options: [
          { value: 'a', label: 'A' },
          { value: 'b', label: 'B' },
        ],
      }),
    );
    const group = el.querySelector('[role="group"]');
    const [a, b] = [...el.querySelectorAll<HTMLButtonElement>('button')];

    click(b as HTMLButtonElement);

    expect(group?.getAttribute('aria-label')).toBe('Формат');
    expect(a?.getAttribute('aria-pressed')).toBe('true');
    expect(b?.getAttribute('aria-pressed')).toBe('false');
    expect(onChange).toHaveBeenCalledWith('b');
  });
});

describe('Stepper', () => {
  function stepper(value: number) {
    const onChange = vi.fn();
    const el = render(
      createElement(Stepper, { label: 'Слайдов', value, min: 1, max: 3, onChange }),
    );
    const dec = el.querySelector<HTMLButtonElement>(`[aria-label="${t('stepper.dec')}"]`);
    const inc = el.querySelector<HTMLButtonElement>(`[aria-label="${t('stepper.inc')}"]`);
    return { el, onChange, dec: dec as HTMLButtonElement, inc: inc as HTMLButtonElement };
  }

  it('increments the value when «Больше» is pressed', () => {
    const { onChange, inc } = stepper(2);

    click(inc);

    expect(onChange).toHaveBeenCalledWith(3);
  });

  it('decrements the value when «Меньше» is pressed', () => {
    const { onChange, dec } = stepper(2);

    click(dec);

    expect(onChange).toHaveBeenCalledWith(1);
  });

  it('marks «Меньше» aria-disabled and ignores it at the minimum, keeping focus on it', () => {
    const { onChange, dec } = stepper(1);
    dec.focus();

    click(dec);

    expect(dec.getAttribute('aria-disabled')).toBe('true');
    expect(dec.disabled).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(dec);
  });

  it('marks «Больше» aria-disabled and ignores it at the maximum', () => {
    const { onChange, inc } = stepper(3);

    click(inc);

    expect(inc.getAttribute('aria-disabled')).toBe('true');
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('Toast', () => {
  it('announces the message politely and hides it after 2 s', () => {
    vi.useFakeTimers();
    const onHide = vi.fn();
    const el = render(createElement(Toast, { message: 'Сохранено', onHide }));
    const region = el.querySelector('[role="status"]');

    act(() => {
      vi.advanceTimersByTime(1999);
    });
    const before = onHide.mock.calls.length;
    act(() => {
      vi.advanceTimersByTime(1);
    });

    expect(region?.getAttribute('aria-live')).toBe('polite');
    expect(region?.textContent).toBe('Сохранено');
    expect(before).toBe(0);
    expect(onHide).toHaveBeenCalledTimes(1);
  });
});

describe('Toast timer', () => {
  it('does not restart the 2 s timer when the parent re-renders with a new onHide', () => {
    vi.useFakeTimers();
    const first = vi.fn();
    const second = vi.fn();
    render(createElement(Toast, { message: 'Сохранено', onHide: first }));
    act(() => {
      vi.advanceTimersByTime(1500);
    });

    act(() => {
      root?.render(createElement(Toast, { message: 'Сохранено', onHide: second }));
    });
    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe('Toast pause', () => {
  // prd 3.22.13.3 (review M1): the timer pauses while the focus is inside the pill, then restarts
  it('hides the toast a full 2 s after the focus leaves its action button', () => {
    vi.useFakeTimers();
    const onHide = vi.fn();
    const onClick = vi.fn();
    const el = render(
      createElement(Toast, {
        message: 'Кадр убран',
        onHide,
        action: { label: 'Вернуть', onClick },
      }),
    );
    const action = el.querySelector<HTMLElement>('[data-testid="toast-action"]');
    act(() => {
      action?.focus();
    });
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    const whileFocused = onHide.mock.calls.length;

    act(() => {
      action?.blur();
    });
    act(() => {
      vi.advanceTimersByTime(1999);
    });
    const beforeEnd = onHide.mock.calls.length;
    act(() => {
      vi.advanceTimersByTime(1);
    });

    expect([whileFocused, beforeEnd]).toEqual([0, 0]);
    expect(onHide).toHaveBeenCalledTimes(1);
  });

  // owner 2026-12-10: hover does not pause; the countdown shows how long is left
  it('keeps counting down while the pointer is over the pill', () => {
    vi.useFakeTimers();
    const onHide = vi.fn();
    render(createElement(Toast, { message: 'Сохранено', onHide }));

    act(() => {
      byTestId('toast').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    act(() => {
      vi.advanceTimersByTime(2000);
    });

    expect(onHide).toHaveBeenCalledTimes(1);
  });

  // owner 2026-12-10: an action toast shows the seconds left and a shrinking bar
  it('shows the seconds left and the bar of an action toast', () => {
    vi.useFakeTimers();
    const onHide = vi.fn();
    render(
      createElement(Toast, {
        message: 'Кадр убран',
        onHide,
        durationMs: 5000,
        action: { label: 'Вернуть', onClick: vi.fn() },
      }),
    );
    const at = (): [string | null, string] => [
      byTestId('toast-countdown').textContent,
      byTestId('toast-countdown-bar').style.width,
    ];
    const start = at();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    const after1s = at();
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    const after4s = at();

    expect([start, after1s, after4s]).toEqual([
      ['5', '100%'],
      ['4', '80%'],
      ['1', '20%'],
    ]);
    expect(byTestId('toast-countdown').getAttribute('aria-hidden')).toBe('true');
  });

  // WCAG 2.2.1: a paused countdown continues from where it stopped
  it('continues the countdown from where the focus paused it', () => {
    vi.useFakeTimers();
    const onHide = vi.fn();
    render(
      createElement(Toast, {
        message: 'Кадр убран',
        onHide,
        durationMs: 5000,
        action: { label: 'Вернуть', onClick: vi.fn() },
      }),
    );
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    act(() => {
      byTestId('toast-action').focus();
    });
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    const whilePaused = byTestId('toast-countdown').textContent;
    act(() => {
      byTestId('toast-action').blur();
    });
    act(() => {
      vi.advanceTimersByTime(2900);
    });
    const beforeEnd = onHide.mock.calls.length;
    act(() => {
      vi.advanceTimersByTime(100);
    });

    expect([whilePaused, beforeEnd]).toEqual(['3', 0]);
    expect(onHide).toHaveBeenCalledTimes(1);
  });

  it('runs the action and hides the toast when the action is clicked', () => {
    const onHide = vi.fn();
    const onClick = vi.fn();
    const el = render(
      createElement(Toast, {
        message: 'Кадр убран',
        onHide,
        action: { label: 'Вернуть', onClick },
      }),
    );

    act(() => {
      el.querySelector<HTMLElement>('[data-testid="toast-action"]')?.click();
    });

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onHide).toHaveBeenCalledTimes(1);
  });

  // code review T71 (re-review M): the pause belongs to one message, not to the next queued one
  it('does not keep the next message paused after the focused one is replaced', () => {
    vi.useFakeTimers();
    const onHide = vi.fn();
    const action = { label: 'Вернуть', onClick: vi.fn() };
    render(createElement(Toast, { message: 'Кадр убран', messageId: 1, onHide, action }));
    act(() => {
      byTestId('toast-action').focus();
    });

    act(() => {
      root?.render(createElement(Toast, { message: 'Сохранено', messageId: 2, onHide }));
    });
    const paused = byTestId('toast').dataset['paused'];
    act(() => {
      vi.advanceTimersByTime(2000);
    });

    expect(paused).toBe('false');
    expect(onHide).toHaveBeenCalledTimes(1);
  });
});

describe('AppHeader theme toggle', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('data-theme');
    localStorage.removeItem(THEME_STORAGE_KEY);
  });

  it('shows the label of the other theme and stores the choice when clicked', () => {
    // prd 3.22.2
    document.documentElement.setAttribute('data-theme', 'light');
    render(createElement(AppHeader));
    const toggle = byTestId('theme-toggle');
    const labelBefore = toggle.textContent;
    const moonBefore = toggle.querySelector('circle') === null; // the sun icon has a circle

    click(toggle);

    expect(labelBefore).toBe(t('theme.toDark'));
    expect(moonBefore).toBe(true);
    expect(toggle.querySelector('circle')).not.toBeNull();
    expect(toggle.textContent).toBe(t('theme.toLight'));
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
  });
});
