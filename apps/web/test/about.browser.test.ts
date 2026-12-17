/** About screen: undecided facts, deletion of the stored analysis, mandatory notices (prd 3.10). */
import { openClipCache } from '@trip-pack/analysis-web';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { t } from '../src/app/i18n/ru';
import { About } from '../src/screens/About';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root.render(createElement(About));
  });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
});

function click(id: string): void {
  act(() => {
    document.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.click();
  });
}

describe('About', () => {
  it('marks every undecided fact with TODO', () => {
    const todos = [...host.querySelectorAll('[data-testid="about-todo"]')];

    // version, contact
    expect(todos.map((el) => el.textContent)).toEqual(['TODO', 'TODO']);
  });

  it('links the privacy policy and the terms of use', () => {
    const links = [...host.querySelectorAll('[data-testid="page-links"] a')];

    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/?page=privacy', '/?page=terms']);
  });

  it('links the licence texts and attributes GeoNames', () => {
    const footer = host.querySelector('[data-testid="about-licenses"]');

    // prd 3.10: the attribution is mandatory (CC BY 4.0)
    expect(footer?.textContent).toContain('GeoNames (CC BY 4.0)');
    expect(footer?.querySelector('a')?.getAttribute('href')).toBe('/licenses/third-party.txt');
  });

  it('says that faces are compared only on the device', () => {
    expect(host.querySelector('[data-testid="about-faces"]')?.textContent).toBe(t('about.faces'));
  });

  it('deletes the stored analysis only after the confirmation', async () => {
    const cache = await openClipCache('about-test');
    await cache.put('digest', new Float32Array([1, 2]));

    click('clear-analysis');
    expect(await cache.get('digest')).not.toBeNull();
    click('confirm-clear-analysis');

    await vi.waitFor(() => {
      expect(host.querySelector('[data-testid="clear-analysis-status"]')?.textContent).toBe(
        t('about.dataCleared'),
      );
    });
    expect(await cache.get('digest')).toBeNull();
    cache.close();
  });
});
