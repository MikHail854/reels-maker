/**
 * A phrase bank that fails to load (prd 3.22.8, T66): the review shows its carousels without caption
 * rows and does not crash; the failure is logged once with an error id (reels-conventions §3).
 */
import type * as Assets from '@trip-pack/assets';
import { loadCaptionBankRu } from '@trip-pack/assets';
import { EMPTY_PLAN_OVERRIDES } from '@trip-pack/core';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { appStore } from '../src/app/store';
import { loadCaptionAssetsOnce } from '../src/pipeline/services';
import { GroupView } from '../src/review/GroupView';
import { reviewModel } from '../src/review/layout';
import { may, planOf, UTC_START } from '../src/review/testPlan';
import { usePlanCaptions } from '../src/review/useReviewData';

vi.mock('@trip-pack/assets', async (importOriginal) => {
  const actual = await importOriginal<typeof Assets>();
  return { ...actual, loadCaptionBankRu: vi.fn() };
});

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
  vi.restoreAllMocks();
});

const PLAN = planOf([
  { id: 'a', dateFrom: may(1, 9) },
  { id: 'b', dateFrom: may(1, 12) },
]);

/** The review's caption hook feeding a group view, as on the Review screen. */
function Probe() {
  const captions = usePlanCaptions();
  const entry = reviewModel(PLAN, EMPTY_PLAN_OVERRIDES, UTC_START).entries[0];
  if (entry === undefined) return null;
  return createElement(GroupView, {
    entry,
    look: 'natural',
    format: '4:5',
    captions,
    suspects: [],
    editingKey: null,
    onEdit: () => undefined,
    renderEditor: () => null,
    onOpenSlide: () => undefined,
    onOpenSuspect: () => undefined,
    onAdd: () => undefined,
    onMove: () => undefined,
  });
}

describe('caption assets failure', () => {
  it('shows the carousels without caption rows when the phrase bank fails to load', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(loadCaptionBankRu).mockRejectedValue(new Error('chunk load failed'));
    appStore.setState({ plan: PLAN, overrides: EMPTY_PLAN_OVERRIDES });
    const el = document.createElement('div');
    document.body.append(el);
    host = el;
    const r = createRoot(el);
    root = r;

    act(() => {
      r.render(createElement(Probe));
    });
    const loaded = await act(() => loadCaptionAssetsOnce());

    expect(loaded).toBeNull();
    expect(el.querySelectorAll('[data-testid="carousel-row"]')).toHaveLength(2);
    expect(el.querySelector('[data-testid="caption-row"]')).toBeNull();
    const logged = error.mock.calls.map((call) => String(call[0]));
    expect(logged.filter((line) => line.includes('caption assets load failed'))).toEqual([
      expect.stringMatching(/caption assets load failed \(error id \w+\)/),
    ]);
  });
});
