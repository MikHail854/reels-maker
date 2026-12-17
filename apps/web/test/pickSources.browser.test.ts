/** Pick screen: picks accumulate, sources are listed and removable (T80, prd 3.27). */
import { MAX_MEDIA_FILES } from '@trip-pack/core';
import type { PickedFile } from '@trip-pack/media-web';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { t } from '../src/app/i18n/ru';
import { appStore } from '../src/app/store';
import { Pick } from '../src/screens/Pick';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root.render(createElement(Pick));
  });
});

afterEach(() => {
  act(() => {
    root.unmount();
    appStore.getState().reset();
  });
  host.remove();
});

const all = (id: string) => [...host.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];

function one(id: string): HTMLElement {
  const el = all(id)[0];
  if (el === undefined) throw new Error(`missing [data-testid="${id}"]`);
  return el;
}

/** Selects files in the multi-select input the way the browser dialog does. */
function choose(...names: string[]): void {
  const input = one('input-files') as HTMLInputElement;
  const transfer = new DataTransfer();
  for (const name of names) transfer.items.add(new File([name], name, { lastModified: 1000 }));
  act(() => {
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function addFolder(folder: string, count: number): void {
  const files: PickedFile[] = Array.from({ length: count }, (_, i) => ({
    file: new File([], `${String(i)}.jpg`, { lastModified: 1000 }),
    relativePath: `${folder}/${String(i)}.jpg`,
  }));
  act(() => {
    appStore.getState().addPicked(files);
  });
}

describe('Pick sources', () => {
  it('adds to the selection and renames the buttons when files are picked again', () => {
    expect(one('pick-files').textContent).toBe(t('pick.files'));

    choose('a.jpg', 'b.jpg');
    choose('c.jpg');

    expect(one('picked-count').dataset['count']).toBe('3');
    expect(all('pick-source').map((el) => el.dataset['count'])).toEqual(['3']);
    expect(one('pick-files').textContent).toBe(t('pick.addFiles'));
    expect(one('pick-folder').textContent).toBe(t('pick.addFolder'));
  });

  it('says that the files are already selected when a pick brings nothing new', () => {
    choose('a.jpg');

    choose('a.jpg');

    expect(one('picked-count').dataset['count']).toBe('1');
    expect(one('pick-nothing-new').textContent).toBe(t('pick.nothingNew'));
  });

  it('removes one source and keeps the focus on the screen when its button is pressed', () => {
    addFolder('DCIM', 2);
    choose('a.jpg');

    act(() => {
      one('pick-source-remove').click();
    });

    expect(appStore.getState().picked.map((p) => p.relativePath)).toEqual(['a.jpg']);
    expect(document.activeElement).toBe(one('pick-files'));
  });

  it('accepts the same files again after the selection was cleared', () => {
    choose('a.jpg');
    expect((one('input-files') as HTMLInputElement).files).toHaveLength(0);

    act(() => {
      one('pick-clear').click();
    });
    expect(all('pick-source')).toHaveLength(0);
    choose('a.jpg');

    expect(one('picked-count').dataset['count']).toBe('1');
  });

  it('blocks «Начать» and «Очистить выбор» while a drop is being read', () => {
    choose('a.jpg');
    let end = (): void => undefined;

    act(() => {
      end = appStore.getState().beginPickReading();
    });
    expect((one('start') as HTMLButtonElement).disabled).toBe(true);
    expect((one('pick-clear') as HTMLButtonElement).disabled).toBe(true);

    act(() => {
      end();
    });
    expect((one('start') as HTMLButtonElement).disabled).toBe(false);
  });

  it('warns before the run only when more than 3000 photos and videos are selected', () => {
    addFolder('A', MAX_MEDIA_FILES);
    expect(all('pick-too-many')).toHaveLength(0);

    addFolder('B', 1);

    expect(one('pick-too-many').textContent).toContain(String(MAX_MEDIA_FILES + 1));
  });
});
