/** Shared steps of the E2E specs: pick → run → review, privacy guard, stored overrides. */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { type BrowserContext, expect, type Locator, type Page } from '@playwright/test';

import { readStoredZip, type ZipEntry } from './zip';

const CLIP = '../../public/models/clip-b32-openai/vision.quantized.onnx';

/**
 * The shipped CLIP model (git-ignored; `python tools/ml/install_app_models.py`), whole or split
 * into `.partN` files for the static host (T22).
 */
export const MODELS_INSTALLED = [CLIP, `${CLIP}.part0`].some((path) =>
  existsSync(fileURLToPath(new URL(path, import.meta.url))),
);
export const NO_MODELS_REASON =
  'shipped models are not installed (python tools/ml/install_app_models.py)';

/** Generous bound for a small trip run (model load + analysis), not a perf target. */
export const RUN_TIMEOUT_MS = 120_000;

/** Picks `files` through the multi-select input and waits for the selection count. */
export async function pickFiles(page: Page, files: ReadonlyArray<string>): Promise<void> {
  await page.getByTestId('input-files').setInputFiles([...files]);
  await expect(page.getByTestId('picked-count')).toHaveAttribute(
    'data-count',
    String(files.length),
  );
}

/** Picks `files`, starts the run and waits for the review screen, opened on all carousels. */
export async function runToAllCarousels(page: Page, files: ReadonlyArray<string>): Promise<void> {
  await pickFiles(page, files);
  await page.getByTestId('start').click();
  await expect(page.getByTestId('screen-review')).toBeVisible({ timeout: RUN_TIMEOUT_MS });
}

/** Opens the first day group from the sidebar (desktop) or the chips (phones). */
export async function openFirstDay(page: Page): Promise<void> {
  await page
    .locator('[data-testid="group-nav"]:visible, [data-testid="group-chip"]:visible')
    .and(page.locator('[data-key^="day:"]'))
    .first()
    .click();
  await expect(page.getByTestId('group-view')).toHaveCount(1);
}

/** {@link runToAllCarousels}, then the first day group (most specs edit one group's rows). */
export async function runToReview(page: Page, files: ReadonlyArray<string>): Promise<void> {
  await runToAllCarousels(page, files);
  await openFirstDay(page);
}

/**
 * Collects every request of the context that leaves the app origin (privacy: no bytes,
 * thumbnails, coordinates or metadata leave the device). `blob:`/`data:` URLs are local.
 */
export function collectForeignRequests(context: BrowserContext, baseURL: string | undefined) {
  const own = new URL(baseURL ?? 'http://localhost').host;
  const foreign: string[] = [];
  context.on('request', (request) => {
    const url = new URL(request.url());
    if (!['blob:', 'data:'].includes(url.protocol) && url.host !== own) foreign.push(request.url());
  });
  return foreign;
}

/** JSON of every stored overrides record (analysis cache DB, prd 3.9.2). */
export function storedOverrides(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const open = indexedDB.open('trip-pack-analysis');
        open.onerror = () => {
          reject(open.error ?? new Error('IndexedDB open failed'));
        };
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('overrides')) {
            db.close();
            resolve('[]');
            return;
          }
          const request = db.transaction('overrides').objectStore('overrides').getAll();
          request.onsuccess = () => {
            db.close();
            resolve(JSON.stringify(request.result));
          };
          request.onerror = () => {
            db.close();
            reject(request.error ?? new Error('IndexedDB read failed'));
          };
        };
      }),
  );
}

/** Key of the summary carousel and its sidebar entry (core `SUMMARY_KEY`). */
export const SUMMARY = 'summary';

/**
 * Removes `showDirectoryPicker` (a browser without the folder API): «Сохранить все» then offers
 * only «Скачать архив» (prd 3.24.2.3). Call before `page.goto`.
 */
export async function withoutDirectoryPicker(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'showDirectoryPicker');
    Reflect.deleteProperty(Window.prototype, 'showDirectoryPicker');
  });
}

/**
 * Replaces the folder picker with a folder `name` of the origin-private file system (no native
 * dialog in a headless run). Call before `page.goto`; read the result with {@link opfsFiles}.
 */
export async function withOpfsDirectoryPicker(page: Page, name: string): Promise<void> {
  await page.addInitScript((folder) => {
    Object.defineProperty(window, 'showDirectoryPicker', {
      configurable: true,
      value: async () => {
        const root = await navigator.storage.getDirectory();
        return root.getDirectoryHandle(folder, { create: true });
      },
    });
  }, name);
}

/** Paths (`a/b/c.jpg`) of every file under OPFS folder `name`, sorted. */
export function opfsFiles(page: Page, name: string): Promise<string[]> {
  return page.evaluate(async (folder) => {
    type Dir = FileSystemDirectoryHandle & {
      entries(): AsyncIterable<[string, FileSystemDirectoryHandle | FileSystemFileHandle]>;
    };
    const out: string[] = [];
    const walk = async (dir: Dir, prefix: string): Promise<void> => {
      for await (const [entry, handle] of dir.entries()) {
        if (handle.kind === 'directory') await walk(handle, `${prefix}${entry}/`);
        else out.push(`${prefix}${entry}`);
      }
    };
    const root = await navigator.storage.getDirectory();
    await walk(await root.getDirectoryHandle(folder), '');
    return out.sort();
  }, name);
}

/** A carousel row of the shown group (prd 3.22.6.4). */
export function row(page: Page, key: string): Locator {
  return page.locator(`[data-testid="carousel-row"][data-key="${key}"]`);
}

/** Keys of the carousel rows of the shown group, in publication order. */
export function rowKeys(page: Page): Promise<string[]> {
  return page
    .getByTestId('carousel-row')
    .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-key') ?? ''));
}

/** Sidebar entries (prd 3.22.6.2): the summary first, then the day groups. */
export function groupNav(page: Page): Locator {
  return page.getByTestId('group-nav');
}

/** Opens «Изменить» of a row and returns its carousel editor (prd 3.22.6.4, 3.11.2). */
export async function openEditor(page: Page, key: string): Promise<Locator> {
  await row(page, key).getByTestId('row-edit').click();
  const editor = row(page, key).getByTestId('carousel-editor');
  await expect(editor).toBeVisible();
  return editor;
}

/** Item ids of the editor's slides, in slide order. */
export function slideIds(editor: Locator): Promise<string[]> {
  return editor
    .getByTestId('slide')
    .evaluateAll((slides) => slides.map((s) => s.getAttribute('data-item-id') ?? ''));
}

/** A saved ZIP: its root folder (= trip name) and its stored entries. */
export type SavedZip = { readonly root: string; readonly entries: ReadonlyArray<ZipEntry> };

/**
 * «Сохранить все» → «Скачать архив» (the primary action everywhere, prd 3.24.2.3) and the
 * downloaded single-part ZIP, read back. Returns the slide count of the dialog summary too.
 */
export async function saveAllZip(page: Page): Promise<SavedZip & { readonly slides: number }> {
  await page.getByTestId('save-all').click();
  await expect(page.getByTestId('save-all-dialog')).toBeVisible();
  const slides = Number(await page.getByTestId('save-all-summary').getAttribute('data-slides'));
  await expect(page.getByTestId('save-all-start')).toHaveAttribute('data-target', 'zip');
  const downloading = page.waitForEvent('download');
  await page.getByTestId('save-all-start').click();
  const download = await downloading;
  await expect(page.getByTestId('save-all-done')).toBeVisible({ timeout: RUN_TIMEOUT_MS });
  const root = download.suggestedFilename().replace(/\.zip$/, '');
  const entries = readStoredZip(await readFile(await download.path()));
  await page.getByTestId('save-all-close').click();
  await expect(page.getByTestId('save-all-dialog')).toHaveCount(0);
  return { root, entries, slides };
}

/** Distinct `<NN title>` folders of saved entries, in entry order. */
export function folders(entries: ReadonlyArray<ZipEntry>): string[] {
  return [...new Set(entries.map((e) => e.name.split('/')[1] ?? ''))];
}
