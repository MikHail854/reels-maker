/**
 * Trip settings form, date range under «Дополнительно» (prd 3.21): collapsed by default, opened on
 * mount and when a range becomes set, never forced closed after the user opened it, with the hint.
 */
import type { DateRange } from '@trip-pack/core';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';

import { t } from '../src/app/i18n/ru';
import { appStore } from '../src/app/store';
import { TripSettingsForm } from '../src/components/TripSettingsForm';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

function render(): HTMLDetailsElement {
  const el = document.createElement('div');
  document.body.append(el);
  host = el;
  const r = createRoot(el);
  root = r;
  act(() => {
    r.render(createElement(TripSettingsForm));
  });
  const details = el.querySelector<HTMLDetailsElement>('[data-testid="settings-advanced"]');
  if (details === null) throw new Error('settings-advanced not rendered');
  return details;
}

function setRange(range: DateRange | null): void {
  act(() => {
    appStore.setState({ settings: { ...appStore.getState().settings, dateRange: range } });
  });
}

/** Clicks the summary and waits for the (asynchronous) `toggle` event to reach React. */
async function toggleByUser(details: HTMLDetailsElement): Promise<void> {
  const toggled = new Promise<void>((resolve) => {
    details.addEventListener('toggle', () => resolve(), { once: true });
  });
  details.querySelector('summary')?.click();
  await act(() => toggled);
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

describe('TripSettingsForm advanced section', () => {
  // prd 3.21
  it('is collapsed when no date range is set', () => {
    setRange(null);

    const details = render();

    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent).toBe(t('settings.advanced'));
  });

  // prd 3.21
  it('holds the date inputs and the gallery hint when rendered', () => {
    const details = render();

    expect(details.querySelector('[data-testid="date-from"]')).not.toBeNull();
    expect(details.querySelector('[data-testid="date-to"]')).not.toBeNull();
    expect(details.textContent).toContain(t('settings.advancedHint'));
  });

  // prd 3.21
  it('is open on mount when a date range is set', () => {
    setRange(RANGE);

    const details = render();

    expect(details.open).toBe(true);
  });

  // prd 3.21
  it('opens when the date range becomes set', () => {
    const details = render();

    setRange(RANGE);

    expect(details.open).toBe(true);
  });

  // prd 3.21
  it('stays open when the user opened it and no range is set', async () => {
    const details = render();

    await toggleByUser(details);
    setRange(null);

    expect(details.open).toBe(true);
  });

  // prd 3.21
  it('stays open when the user opened it and the range is cleared', async () => {
    const details = render();
    await toggleByUser(details);
    setRange(RANGE);

    setRange(null);

    expect(details.open).toBe(true);
  });

  // prd 3.21
  it('stays closed when the user closed it while a range is set', async () => {
    setRange(RANGE);
    const details = render();

    await toggleByUser(details);
    setRange(OTHER_RANGE);

    expect(details.open).toBe(false);
  });
});
