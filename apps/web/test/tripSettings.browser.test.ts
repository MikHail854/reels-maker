/**
 * Trip settings UI (T62): the Review popover (prd 3.22.6.5 — draft until «Применить», Esc / outside
 * click discards, «Подобрать другие кадры» = new seed with the edits, focus inside while open) and
 * the date range under «Дополнительно» on Pick (prd 3.21, 3.22.4).
 */
import type { DateRange } from '@trip-pack/core';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';

import '../src/index.css'; // real layout for the phone viewport test

import { lookKey, t } from '../src/app/i18n/ru';
import { appStore } from '../src/app/store';
import { TripSettingsButton } from '../src/review/TripSettingsButton';
import { Pick } from '../src/screens/Pick';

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

function find<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.querySelector<T>(`[data-testid="${id}"]`);
}

function byTestId<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = find<T>(id);
  if (el === null) throw new Error(`missing [data-testid="${id}"]`);
  return el;
}

function click(target: Element): void {
  act(() => {
    (target as HTMLElement).click();
  });
}

function press(target: Element, key: string): void {
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
}

const valueProperty = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');

/** Sets a controlled input's value the way React notices (native setter + `input`). */
function typeInto(input: HTMLInputElement, value: string): void {
  act(() => {
    valueProperty?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function setRange(range: DateRange | null): void {
  act(() => {
    appStore.setState({ settings: { ...appStore.getState().settings, dateRange: range } });
  });
}

function openPopover(): HTMLElement {
  render(createElement(TripSettingsButton));
  const opener = byTestId('trip-settings');
  opener.focus();
  click(opener);
  return byTestId('trip-settings-popover');
}

function button(panel: HTMLElement, label: string): HTMLElement {
  const found = [...panel.querySelectorAll<HTMLElement>('button')].find(
    (b) => b.getAttribute('aria-label') === label || b.textContent === label,
  );
  if (found === undefined) throw new Error(`missing button ${label}`);
  return found;
}

function shownSize(panel: HTMLElement): string {
  return panel.querySelector('output')?.textContent ?? '';
}

const RANGE: DateRange = { fromWallMs: Date.UTC(2026, 6, 1), toWallMs: Date.UTC(2026, 6, 15) - 1 };
const OTHER_RANGE: DateRange = {
  fromWallMs: Date.UTC(2026, 6, 2),
  toWallMs: Date.UTC(2026, 6, 15) - 1,
};

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  host?.remove();
  root = null;
  host = null;
  appStore.getState().reset();
});

describe('TripSettingsPopover', () => {
  // prd 3.22.6.5: focus is trapped while open (moves inside on open)
  it('moves focus inside the panel and shows the current values when opened', () => {
    const panel = openPopover();

    expect(panel.getAttribute('role')).toBe('dialog');
    expect(panel.contains(document.activeElement)).toBe(true);
    expect(shownSize(panel)).toBe(t('settings.carouselSizeValue', { n: 10 }));
    expect(panel.textContent).toContain(t('settings.carouselSizeHint'));
    expect(button(panel, t(lookKey('natural'))).getAttribute('aria-pressed')).toBe('true');
  });

  // prd 3.22.6.5: Esc discards edits
  it('keeps the settings and returns focus to the opener when edits are discarded with Esc', () => {
    const panel = openPopover();
    click(button(panel, t('stepper.inc')));
    click(button(panel, t(lookKey('film'))));

    press(panel, 'Escape');

    expect(find('trip-settings-popover')).toBeNull();
    expect(appStore.getState().settings.carouselSize).toBe(10);
    expect(appStore.getState().settings.look).toBe('natural');
    expect(document.activeElement).toBe(byTestId('trip-settings'));
  });

  // prd 3.22.6.5: a reopened popover starts from the stored values, not the discarded draft
  it('shows the stored size when reopened after a discarded edit', () => {
    const panel = openPopover();
    click(button(panel, t('stepper.inc')));
    press(panel, 'Escape');

    click(byTestId('trip-settings'));

    expect(shownSize(byTestId('trip-settings-popover'))).toBe(
      t('settings.carouselSizeValue', { n: 10 }),
    );
  });

  // prd 3.22.6.5: outside click discards edits
  it('keeps the settings when the outside overlay is clicked', () => {
    const panel = openPopover();
    click(button(panel, t('stepper.dec')));

    act(() => {
      byTestId('trip-settings-popover-overlay').dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true }),
      );
    });

    expect(find('trip-settings-popover')).toBeNull();
    expect(appStore.getState().settings.carouselSize).toBe(10);
  });

  // prd 3.22.6.5: «Применить» rebuilds with the edited values
  it('stores the edited size and look and closes when «Применить» is pressed', () => {
    const panel = openPopover();
    click(button(panel, t('stepper.inc')));
    click(button(panel, t('stepper.inc')));
    click(button(panel, t(lookKey('warm'))));

    click(byTestId('settings-apply'));

    expect(find('trip-settings-popover')).toBeNull();
    expect(appStore.getState().settings.carouselSize).toBe(12);
    expect(appStore.getState().settings.look).toBe('warm');
  });

  // prd 3.22.6.5 + 3.21: the date range is part of the draft
  it('stores the typed date range only when «Применить» is pressed', () => {
    const panel = openPopover();
    typeInto(byTestId<HTMLInputElement>('date-from'), '2026-07-01');
    typeInto(byTestId<HTMLInputElement>('date-to'), '2026-07-14');
    expect(appStore.getState().settings.dateRange).toBeNull();

    click(byTestId('settings-apply'));

    expect(panel.isConnected).toBe(false);
    expect(appStore.getState().settings.dateRange).toEqual(RANGE);
  });

  // prd 2.1: an invalid range is reported and nothing changes
  it('stays open with the message when «Применить» is pressed with from after to', () => {
    const panel = openPopover();
    typeInto(byTestId<HTMLInputElement>('date-from'), '2026-07-15');
    typeInto(byTestId<HTMLInputElement>('date-to'), '2026-07-01');

    click(byTestId('settings-apply'));

    expect(panel.isConnected).toBe(true);
    expect(byTestId('validation').textContent).toBe(t('settings.invalid.dateRange'));
    expect(appStore.getState().settings.dateRange).toBeNull();
  });

  it('clears the message of a discarded draft when closed with Esc', () => {
    const panel = openPopover();
    typeInto(byTestId<HTMLInputElement>('date-from'), '2026-07-15');
    typeInto(byTestId<HTMLInputElement>('date-to'), '2026-07-01');
    click(byTestId('settings-apply'));

    press(panel, 'Escape');

    expect(appStore.getState().validation).toBeNull();
  });

  it('clears the message of an invalid apply when the draft is edited again', () => {
    const panel = openPopover();
    typeInto(byTestId<HTMLInputElement>('date-from'), '2026-07-15');
    typeInto(byTestId<HTMLInputElement>('date-to'), '2026-07-01');
    click(byTestId('settings-apply'));

    typeInto(byTestId<HTMLInputElement>('date-to'), '2026-07-20');

    expect(panel.isConnected).toBe(true);
    expect(find('validation')).toBeNull();
    expect(appStore.getState().validation).toBeNull();
  });

  // prd 3.22.6.5: «Подобрать другие кадры» = new seed (the edits go with it)
  it('stores a new seed with the edited size and look and closes when «Подобрать другие кадры» is pressed', () => {
    const seed = appStore.getState().settings.seed;
    const panel = openPopover();
    click(button(panel, t('stepper.dec')));
    click(button(panel, t(lookKey('film'))));

    click(button(panel, t('settings.reshuffle')));

    expect(find('trip-settings-popover')).toBeNull();
    expect(appStore.getState().settings.seed).not.toBe(seed);
    expect(appStore.getState().settings.carouselSize).toBe(9);
    expect(appStore.getState().settings.look).toBe('film');
  });

  // prd 3.21 in the popover: «Дополнительно: даты поездки», open when a range is set
  it('shows the date section open with the stored range when a range is set', () => {
    setRange(RANGE);

    openPopover();

    const details = byTestId<HTMLDetailsElement>('settings-advanced');
    expect(details.open).toBe(true);
    expect(details.querySelector('summary')?.textContent).toBe(t('settings.advancedDates'));
    expect(byTestId<HTMLInputElement>('date-from').value).toBe('2026-07-01');
  });

  // prd 3.22.6.5: stepper 3–20
  it('does not go above 20 when «Больше» is pressed at the maximum', () => {
    act(() => {
      appStore.getState().changeSettings({ carouselSize: 20 });
    });
    const panel = openPopover();

    click(button(panel, t('stepper.inc')));
    click(byTestId('settings-apply'));

    expect(appStore.getState().settings.carouselSize).toBe(20);
  });
});

/** Resolves after the next two frames (ResizeObserver callbacks run before paint). */
async function nextFrames(): Promise<void> {
  await act(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

describe('TripSettingsPopover on a phone viewport', () => {
  afterEach(async () => {
    await page.viewport(414, 896);
  });

  // prd 3.22.1 (mobile from 360 px): the panel is re-placed when «Дополнительно» grows it
  it('keeps «Применить» inside the viewport when «Дополнительно» is opened', async () => {
    await page.viewport(360, 667);
    render(createElement('div', { style: { paddingTop: 300 } }, createElement(TripSettingsButton)));
    click(byTestId('trip-settings'));
    const panel = byTestId('trip-settings-popover');
    await nextFrames();
    await toggleByUser(byTestId<HTMLDetailsElement>('settings-advanced'));
    await nextFrames();

    const apply = byTestId('settings-apply').getBoundingClientRect();
    expect(apply.bottom).toBeLessThanOrEqual(window.innerHeight);
    expect(panel.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
  });
});

/** Renders Pick and returns its «Дополнительно» section. */
function renderPickAdvanced(): HTMLDetailsElement {
  render(createElement(Pick));
  return byTestId<HTMLDetailsElement>('settings-advanced');
}

/** Clicks the summary and waits for the (asynchronous) `toggle` event to reach React. */
async function toggleByUser(details: HTMLDetailsElement): Promise<void> {
  const toggled = new Promise<void>((resolve) => {
    details.addEventListener('toggle', () => resolve(), { once: true });
  });
  details.querySelector('summary')?.click();
  await act(() => toggled);
}

describe('Pick', () => {
  // prd 3.22.4: carousel size and look moved to the trip settings of Review
  it('shows the limits and no carousel size or look controls when rendered', () => {
    const el = render(createElement(Pick));

    expect(el.textContent).toContain(t('pick.limits'));
    expect(el.textContent).not.toContain(t('settings.carouselSize'));
    expect(el.textContent).not.toContain(t('settings.look'));
    expect(byTestId('privacy-note').textContent).toBe(t('pick.privacy'));
  });

  // prd 3.22.4: no run without files
  it('hides «Начать» when nothing is picked', () => {
    render(createElement(Pick));

    expect(find('start')).toBeNull();
  });

  // prd 3.21, 3.22.4: before a run the range is stored at once
  it('stores the typed start date at once when no trip has run', () => {
    renderPickAdvanced();

    typeInto(byTestId<HTMLInputElement>('date-from'), '2026-07-01');

    expect(appStore.getState().settings.dateRange?.fromWallMs).toBe(Date.UTC(2026, 6, 1));
  });
});

describe('Pick «Дополнительно» section', () => {
  // prd 3.21
  it('is collapsed when no date range is set', () => {
    setRange(null);

    const details = renderPickAdvanced();

    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent).toBe(t('settings.advanced'));
  });

  // prd 3.21
  it('holds the date inputs and the gallery hint when rendered', () => {
    const details = renderPickAdvanced();

    expect(details.querySelector('[data-testid="date-from"]')).not.toBeNull();
    expect(details.querySelector('[data-testid="date-to"]')).not.toBeNull();
    expect(details.textContent).toContain(t('settings.advancedHint'));
  });

  // prd 3.21
  it('is open on mount when a date range is set', () => {
    setRange(RANGE);

    const details = renderPickAdvanced();

    expect(details.open).toBe(true);
  });

  // prd 3.21
  it('opens when the date range becomes set', () => {
    const details = renderPickAdvanced();

    setRange(RANGE);

    expect(details.open).toBe(true);
  });

  // prd 3.21
  it('stays open when the user opened it and the range is cleared', async () => {
    const details = renderPickAdvanced();
    await toggleByUser(details);
    setRange(RANGE);

    setRange(null);

    expect(details.open).toBe(true);
  });

  // prd 3.21
  it('stays closed when the user closed it while a range is set', async () => {
    setRange(RANGE);
    const details = renderPickAdvanced();

    await toggleByUser(details);
    setRange(OTHER_RANGE);

    expect(details.open).toBe(false);
  });
});
