/** Shared steps of the E2E specs: pick → run → review, privacy guard, stored overrides. */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { type BrowserContext, expect, type Page } from '@playwright/test';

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

/** Picks `files`, starts the run and waits for the review screen. */
export async function runToReview(page: Page, files: ReadonlyArray<string>): Promise<void> {
  await pickFiles(page, files);
  await page.getByTestId('start').click();
  await expect(page.getByTestId('screen-review')).toBeVisible({ timeout: RUN_TIMEOUT_MS });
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

/** Item ids of a carousel, in slide order. */
export function slideIds(page: Page, carouselIndex = 0): Promise<string[]> {
  return page
    .getByTestId('carousel')
    .nth(carouselIndex)
    .getByTestId('slide')
    .evaluateAll((slides) => slides.map((s) => s.getAttribute('data-item-id') ?? ''));
}
