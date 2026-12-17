/**
 * Several groups on one page (prd 3.22.6.4, the «all» view on open): they share one toast queue, so
 * only the last removal is undoable (prd 3.22.13.3), and one save at a time, so the next save
 * releases what another group prepared (prd 3.22.7.1, prd 3.24.2.2).
 */
import { type AppliedPlan, EMPTY_PLAN_OVERRIDES, type PlanOverrides } from '@trip-pack/core';
import { act, createElement, Fragment } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { appStore, useApp } from '../src/app/store';
import { ToastHost } from '../src/components/ui/ToastHost';
import { useToastQueue } from '../src/components/ui/toastQueue';
import type { CarouselSaveInput, CarouselSaveResult } from '../src/export/exportJob';
import type { TripSession } from '../src/pipeline/session';
import { GroupView } from '../src/review/GroupView';
import { reviewModel } from '../src/review/layout';
import { may, planOf, UTC_START } from '../src/review/testPlan';
import type { CarouselSaveDeps } from '../src/review/useCarouselSave';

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

/** Day 1 with carousel `a`, day 2 with carousel `b`. */
const PLAN = planOf([
  { id: 'a', dateFrom: may(1) },
  { id: 'b', dateFrom: may(2) },
]);

function Groups({ deps }: { deps: Partial<CarouselSaveDeps> }) {
  const overrides = useApp((s) => s.overrides);
  const toasts = useToastQueue();
  return createElement(
    Fragment,
    null,
    reviewModel(PLAN, overrides, UTC_START).entries.map((entry) =>
      createElement(GroupView, {
        key: entry.key,
        entry,
        toasts,
        look: 'natural',
        format: '4:5',
        captions: null,
        suspects: [],
        editingKey: null,
        onEdit: () => undefined,
        renderEditor: () => null,
        onOpenSlide: () => undefined,
        onOpenSuspect: () => undefined,
        onAdd: () => undefined,
        onMove: () => undefined,
        saveDeps: deps,
      }),
    ),
    createElement(ToastHost, { toasts }),
  );
}

function mount(deps: Partial<CarouselSaveDeps> = {}): HTMLElement {
  const overrides = EMPTY_PLAN_OVERRIDES;
  const applied: AppliedPlan = { plan: PLAN, skipCarousels: [] };
  const session = {
    items: [],
    offsetResolver: () => 0,
    overrides,
    ingest: { files: new Map() },
  } as unknown as TripSession;
  appStore.setState({
    session,
    applied,
    plan: PLAN,
    overrides,
    setOverrides: (update: (o: PlanOverrides) => PlanOverrides) => {
      appStore.setState((s) => ({ overrides: update(s.overrides) }));
    },
  });
  const el = document.createElement('div');
  document.body.append(el);
  host = el;
  const r = createRoot(el);
  root = r;
  act(() => {
    r.render(createElement(Groups, { deps }));
  });
  return el;
}

function inRow(el: HTMLElement, key: string, testId: string): HTMLElement | null {
  return el.querySelector<HTMLElement>(
    `[data-testid="carousel-row"][data-key="${key}"] [data-testid="${testId}"]`,
  );
}

function click(target: HTMLElement | null): void {
  if (target === null) throw new Error('no element');
  act(() => {
    target.click();
  });
}

describe('several review groups on one page', () => {
  it('shows one toast that undoes the last removal when slides of two groups are removed', () => {
    const el = mount();

    click(inRow(el, 'b', 'row-slide-remove'));
    click(inRow(el, 'a', 'row-slide-remove'));

    expect(el.querySelectorAll('[data-testid="toast"]')).toHaveLength(1);
    click(el.querySelector<HTMLElement>('[data-testid="toast-action"]'));
    expect(Object.keys(appStore.getState().overrides.carousels)).toEqual(['b']);
  });

  it('releases the prepared slides when a save of another group starts', async () => {
    const files = [new File([new Uint8Array(1)], '01.jpg', { type: 'image/jpeg' })];
    const rendered = Promise.resolve<CarouselSaveResult>({ kind: 'files', files });
    const runJob = vi
      .fn<(input: CarouselSaveInput) => Promise<CarouselSaveResult>>()
      .mockReturnValueOnce(rendered)
      .mockReturnValue(new Promise(() => undefined));
    const el = mount({
      capabilities: () => ({ coarsePointer: true, shareFiles: true, directory: false }),
      runJob,
    });
    click(inRow(el, 'a', 'row-save'));
    await act(async () => {
      await rendered;
    });
    expect(inRow(el, 'a', 'row-share')).not.toBeNull();

    click(inRow(el, 'b', 'row-save'));

    expect(runJob).toHaveBeenCalledTimes(2);
    expect(inRow(el, 'a', 'row-share')).toBeNull();
    expect((inRow(el, 'a', 'row-save') as HTMLButtonElement).disabled).toBe(true);
  });
});
