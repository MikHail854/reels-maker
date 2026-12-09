/**
 * Processing and Excluded screens (T65, prd 3.22.5, 3.22.9): the ETA appears only once the rule
 * allows it, the partial-results strip shows the draft covers, the Excluded screen shows one reason
 * at a time with a reason list, and «Вернуть» still edits the overrides (prd 3.11.3).
 */
import {
  EMPTY_PLAN_OVERRIDES,
  type ExcludedItem,
  type MediaItem,
  type PlanOverrides,
} from '@trip-pack/core';
import type { PickedFile } from '@trip-pack/media-web';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';

import { t } from '../src/app/i18n/ru';
import { type AppStore, appStore } from '../src/app/store';
import type { TripDraft, TripProgress } from '../src/pipeline/runTrip';
import { Excluded } from '../src/screens/Excluded';
import { Processing } from '../src/screens/Processing';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;
const initial = appStore.getState();

function render(node: Parameters<Root['render']>[0]): HTMLElement {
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

function query(el: HTMLElement, testId: string): HTMLElement | null {
  return el.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  host?.remove();
  root = null;
  host = null;
  act(() => {
    appStore.getState().reset(); // releases tracked resources (the draft's image service)
    appStore.setState(initial, true);
  });
});

const analysis = (done: number): TripProgress => ({
  stage: 'analysis',
  done,
  total: 100,
  fromCache: 0,
});

function picked(n: number): PickedFile[] {
  return Array.from({ length: n }, (_, i) => ({
    file: new File([], `p${String(i)}.jpg`),
    relativePath: `p${String(i)}.jpg`,
  }));
}

describe('Processing', () => {
  function setProgress(progress: TripProgress): void {
    act(() => {
      appStore.setState({ progress });
    });
  }

  it('shows the file count line with the plural form when rendered', () => {
    appStore.setState({ screen: 'processing', picked: picked(3), progress: null });

    const el = render(createElement(Processing));

    // prd 3.22.5: «{N} файлов. Всё считается на этом устройстве …»
    expect(el.textContent).toContain('3 файла. Всё считается на этом устройстве');
    expect(query(el, 'processing-percent')?.textContent).toBe(t('processing.percent', { n: 0 }));
  });

  it('hides the ETA while under 10 s of the stage have passed', () => {
    let nowMs = 0;
    appStore.setState({ screen: 'processing', picked: picked(100), progress: analysis(0) });
    const el = render(createElement(Processing, { now: () => nowMs }));

    nowMs = 9_000;
    setProgress(analysis(50));

    // prd 3.22.5: ETA hidden until ≥ 5 % and ≥ 10 s.
    expect(query(el, 'processing-eta')).toBeNull();
  });

  it('shows the ETA from the stage rate when 5 % and 10 s are reached', () => {
    let nowMs = 0;
    appStore.setState({ screen: 'processing', picked: picked(100), progress: analysis(0) });
    const el = render(createElement(Processing, { now: () => nowMs }));

    nowMs = 20_000;
    setProgress(analysis(10)); // 90 left at 0.5/s → 180 s

    expect(query(el, 'processing-eta')?.textContent).toBe('Около 3 минут');
    expect(query(el, 'processing-bar')?.getAttribute('aria-valuenow')).toBe(
      String(Math.floor(10 + 8.5)),
    );
  });

  it('shows up to 9 draft covers and the excluded count when a draft exists', () => {
    const chapters = Array.from({ length: 11 }, (_, i) => ({
      carousel: { coverId: `c${String(i)}` },
    }));
    const plan = { chapters, excluded: [{}, {}] };
    const draft = {
      plan,
      applied: { plan, skipCarousels: [] },
      analyzed: 1,
      total: 2,
      items: [] as MediaItem[],
      files: new Map<string, File>(),
    } as unknown as TripDraft;
    appStore.setState({ screen: 'processing', picked: picked(2), draft });

    const el = render(createElement(Processing));

    expect(query(el, 'partial-covers')?.getAttribute('data-count')).toBe('9');
    expect(query(el, 'partial-results')?.textContent).toContain(
      t('processing.partial.title', { k: 2 }),
    );
  });
});

describe('Excluded', () => {
  function item(id: string): MediaItem {
    return { id, kind: 'photo', fileName: `${id}.jpg` } as unknown as MediaItem;
  }

  function setup(excluded: ReadonlyArray<ExcludedItem>) {
    let overrides: PlanOverrides = EMPTY_PLAN_OVERRIDES;
    const setOverrides: AppStore['setOverrides'] = (updater) => {
      overrides = updater(overrides);
    };
    appStore.setState({
      screen: 'excluded',
      plan: { excluded } as never,
      session: {
        items: excluded.map((e) => item(e.itemId)),
        ingest: { files: new Map() },
      } as never,
      setOverrides,
    });
    const el = render(createElement(Excluded));
    return { el, overrides: () => overrides };
  }

  const BLURRY: ExcludedItem = { itemId: 'b1', reason: 'blurry' };
  const DARK: ExcludedItem = { itemId: 'd1', reason: 'dark' };

  it('lists every reason with its count and shows the first one when opened', () => {
    const { el } = setup([BLURRY, DARK, { itemId: 'd2', reason: 'dark' }]);

    const reasons = [...el.querySelectorAll<HTMLElement>('[data-testid="excluded-reason"]')];

    expect(reasons.map((r) => [r.dataset['reason'], r.dataset['count']])).toEqual([
      ['blurry', '1'],
      ['dark', '2'],
    ]);
    expect(query(el, 'excluded-group')?.dataset['reason']).toBe('blurry');
    expect(query(el, 'excluded-total')?.textContent).toBe(t('excluded.intro', { n: 3 }));
  });

  it('shows the picked reason when its entry is clicked', () => {
    const { el } = setup([BLURRY, DARK]);

    act(() => {
      el.querySelector<HTMLElement>('[data-testid="excluded-reason"][data-reason="dark"]')?.click();
    });

    expect(query(el, 'excluded-group')?.dataset['reason']).toBe('dark');
    expect(
      el
        .querySelector('[data-testid="excluded-reason"][data-reason="dark"]')
        ?.getAttribute('aria-current'),
    ).toBe('true');
  });

  it('adds the item to overrides.restored when «Вернуть» is clicked', () => {
    const { el, overrides } = setup([BLURRY]);

    act(() => {
      query(el, 'excluded-restore')?.click();
    });

    // prd 3.11.3: restore → overrides.restored.
    expect(overrides().restored).toEqual(['b1']);
    expect(query(el, 'excluded-announce')?.textContent).toBe(
      t('excluded.restored', { name: 'b1.jpg' }),
    );
  });

  it('shows the empty message when nothing is excluded', () => {
    const { el } = setup([]);

    expect(query(el, 'excluded-empty')).not.toBeNull();
    expect(query(el, 'excluded-reason')).toBeNull();
  });
});
