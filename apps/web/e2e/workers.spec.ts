/**
 * Worker / wasm wiring of the real pipeline (T20a): picks synthetic JPEGs through the UI, runs the
 * whole pipeline with the shipped models and checks that the ONNX Runtime wasm (embedding worker),
 * the MediaPipe wasm loader and face models (faces worker) are fetched same-origin and load without
 * an `E_MODEL_LOAD_FAILED` warning. Runs against `vite preview` (playwright.config) or against a
 * dev server already listening on the same port (`reuseExistingServer`).
 *
 * Needs the git-ignored model files (`python tools/ml/install_app_models.py`); skipped without them.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, type Page, test } from '@playwright/test';

import { openEditor, row, rowKeys } from './fixtures/app';

const MODEL = fileURLToPath(
  new URL('../public/models/clip-b32-openai/vision.quantized.onnx.part0', import.meta.url),
);
const PHOTOS = 8;

/** Synthetic photos drawn in the page (no committed binaries, no user media). */
async function syntheticJpegs(page: Page, count: number): Promise<string[]> {
  return page.evaluate(async (n) => {
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      const canvas = new OffscreenCanvas(640, 480);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no 2d context');
      const gradient = ctx.createLinearGradient(0, 0, 640, 480);
      gradient.addColorStop(0, `hsl(${String(i * 45)}, 70%, 55%)`);
      gradient.addColorStop(1, `hsl(${String(i * 45 + 120)}, 60%, 35%)`);
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, 640, 480);
      // A different pattern family per photo: one family embeds so close together that
      // near-identical-slide filtering (prd 3.16.2) would leave a single slide.
      const style = i % 4;
      for (let k = 0; k < 40; k++) {
        const hsl = `hsl(${String((i * 37 + k * 23) % 360)}, 80%, ${String(30 + (k % 5) * 10)}%)`;
        ctx.fillStyle = hsl;
        ctx.strokeStyle = hsl;
        ctx.lineWidth = 12;
        ctx.beginPath();
        if (style === 0) {
          ctx.arc(
            (k * 97 + i * 13) % 640,
            (k * 53 + i * 29) % 480,
            10 + (k % 7) * 6,
            0,
            Math.PI * 2,
          );
          ctx.fill();
        } else if (style === 1 && k < 10) {
          ctx.fillRect(0, k * 48, 640, 24);
        } else if (style === 2 && k < 35) {
          ctx.fillRect((k % 7) * 92, Math.floor(k / 7) * 96, 92, 96);
        } else if (style === 3 && k < 20) {
          ctx.arc(320, 240, 16 + k * 16, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      bytes.forEach((b) => (binary += String.fromCharCode(b)));
      out.push(btoa(binary));
    }
    return out;
  }, count);
}

test.describe('pipeline workers', () => {
  test.skip(!existsSync(MODEL), 'shipped models are not installed');

  test('loads the ORT and MediaPipe wasm inside module workers when a trip is analyzed', async ({
    page,
    context,
    baseURL,
  }) => {
    test.setTimeout(240_000);
    const fetched = new Map<string, number>();
    context.on('response', (response) => {
      fetched.set(new URL(response.url()).pathname, response.status());
    });
    // Privacy: nothing leaves the device (CSP connect-src 'self'; e.g. the MediaPipe usage logger).
    const foreign: string[] = [];
    const ownHost = new URL(baseURL ?? 'http://localhost').host;
    context.on('request', (request) => {
      const url = new URL(request.url());
      if (!['blob:', 'data:'].includes(url.protocol) && url.host !== ownHost) {
        foreign.push(request.url());
      }
    });
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      // MediaPipe prints its TFLite "INFO: Created … delegate" lines through console.error.
      if (msg.type() === 'error' && !msg.text().startsWith('INFO:')) consoleErrors.push(msg.text());
    });
    // Under parallel load Chromium may fail to store the 11 MB ORT wasm in its HTTP cache and abort
    // that response; ORT then loads the file again without streaming (the asserts below prove it).
    let ortCacheFailures = 0;
    context.on('requestfailed', (request) => {
      const isOrt = /ort-wasm-simd-threaded.*\.wasm$/.test(new URL(request.url()).pathname);
      if (isOrt && request.failure()?.errorText === 'net::ERR_CACHE_WRITE_FAILURE') {
        ortCacheFailures += 1;
      }
    });
    await page.goto('/');
    const jpegs = await syntheticJpegs(page, PHOTOS);

    await page.getByTestId('input-files').setInputFiles(
      jpegs.map((b64, i) => ({
        name: `photo-${String(i)}.jpg`,
        mimeType: 'image/jpeg',
        buffer: Buffer.from(b64, 'base64'),
      })),
    );
    await expect(page.getByTestId('picked-count')).toHaveAttribute('data-count', String(PHOTOS));
    await page.getByTestId('start').click();
    await expect(page.getByTestId('screen-review')).toBeVisible({ timeout: 200_000 });

    const paths = [...fetched.keys()];
    const ok = (pattern: RegExp) => paths.some((p) => pattern.test(p) && fetched.get(p) === 200);
    expect(ok(/ort-wasm-simd-threaded.*\.wasm$/), `ORT wasm in ${paths.join(', ')}`).toBe(true);
    expect(ok(/vision\.quantized\.onnx\.part\d+$/)).toBe(true);
    expect(
      ok(/mediapipe\/wasm-[\d.]+\/vision_wasm_module_internal\.js$/),
      [...fetched].map(([p, s]) => `${p} ${String(s)}`).join('\n'),
    ).toBe(true);
    expect(ok(/mediapipe\/wasm-[\d.]+\/vision_wasm_module_internal\.wasm$/)).toBe(true);
    expect(ok(/blaze_face_full_range\.tflite$/)).toBe(true);
    expect(ok(/sface\/face_recognition_sface_2021dec\.onnx\.part\d+$/)).toBe(true); // T32
    await expect(
      page.locator('[data-testid="warning"][data-code="E_MODEL_LOAD_FAILED"]'),
    ).toHaveCount(0);
    await expect(page.getByTestId('error-blocking')).toHaveCount(0);
    const streamingFallback =
      /^(wasm streaming compile failed: .*Response body loading was aborted|falling back to ArrayBuffer instantiation)$/;
    const unexpected = consoleErrors.filter(
      (text) => ortCacheFailures === 0 || !streamingFallback.test(text),
    );
    expect(unexpected).toEqual([]);
    expect(foreign).toEqual([]);
  });

  test('renders carousel previews, opens the full-screen viewer and applies edits on review', async ({
    page,
  }) => {
    // prd 3.11.1 (export-path previews), 3.11.2 (edits), 3.11.5 (viewer) — T20b
    test.setTimeout(240_000);
    await page.goto('/');
    const jpegs = await syntheticJpegs(page, PHOTOS);
    await page.getByTestId('input-files').setInputFiles(
      jpegs.map((b64, i) => ({
        name: `photo-${String(i)}.jpg`,
        mimeType: 'image/jpeg',
        buffer: Buffer.from(b64, 'base64'),
      })),
    );
    await page.getByTestId('start').click();
    await expect(page.getByTestId('screen-review')).toBeVisible({ timeout: 200_000 });

    const [key = ''] = await rowKeys(page);
    const strip = row(page, key).getByTestId('row-strip');
    await expect(strip).toBeVisible();
    const count = Number(await strip.getAttribute('data-count'));
    expect(count).toBeGreaterThanOrEqual(3);
    await expect(strip.getByTestId('slide-canvas').first()).toHaveAttribute('data-state', 'ready', {
      timeout: 30_000,
    });

    const firstSlide = strip.getByTestId('slide-open').first();
    await firstSlide.click();
    const viewer = page.getByTestId('photo-viewer');
    await expect(viewer).toBeVisible();
    await expect(page.getByTestId('viewer-canvas')).toHaveAttribute('data-state', 'ready');
    const firstId = await viewer.getAttribute('data-item-id');
    await page.keyboard.press('ArrowRight');
    await expect(viewer).not.toHaveAttribute('data-item-id', firstId ?? '');
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    await expect(firstSlide).toBeFocused();

    // prd 3.11.5: a click on the backdrop closes; on the photo, or a drag on the backdrop, does not.
    // Opened by a double-click at the tile's left edge: its second click lands on the backdrop.
    await firstSlide.dblclick({ position: { x: 5, y: 60 } });
    const canvas = page.getByTestId('viewer-canvas');
    await expect(canvas).toHaveAttribute('data-state', 'ready');
    const box = await canvas.boundingBox();
    if (box === null) throw new Error('viewer canvas has no box');
    const y = box.y + box.height / 2;
    expect(box.x).toBeGreaterThan(40); // backdrop visible at the sides
    // The photo area is the whole screen, the controls lie over it.
    const stage = await canvas.locator('..').boundingBox();
    expect(stage).toEqual({ x: 0, y: 0, ...page.viewportSize() });
    // On whole pixels: a fractional box is resampled by the browser and looks soft.
    expect([box.x, box.y, box.width, box.height].every(Number.isInteger)).toBe(true);
    // A click on the photo hides the controls (retried: clicks are
    // ignored right after opening).
    await expect(async () => {
      await page.mouse.click(box.x + box.width / 2, y);
      await expect(viewer).toHaveAttribute('data-controls', 'hidden', { timeout: 400 });
    }).toPass({ timeout: 5_000 });
    // A double-click where a hidden button lies zooms; the button appearing under it is not pressed.
    const next = await page.getByTestId('viewer-next').boundingBox();
    if (next === null) throw new Error('no next button');
    const shownId = await viewer.getAttribute('data-item-id');
    await page.setViewportSize({ width: 400, height: 200 }); // the photo lies under the buttons
    await expect.poll(async () => (await canvas.boundingBox())?.height).toBeLessThan(205); // refitted
    const small = await page.getByTestId('viewer-next').boundingBox();
    if (small === null) throw new Error('no next button');
    await page.mouse.dblclick(small.x + small.width / 2, small.y + small.height / 2);
    await expect(canvas).not.toHaveAttribute('data-scale', '1');
    expect(await viewer.getAttribute('data-item-id')).toBe(shownId);
    await page.keyboard.press('0');
    await expect(canvas).toHaveAttribute('data-scale', '1');
    await page.setViewportSize({ width: 1280, height: 720 });
    // A click in the gap between two buttons neither closes the viewer nor hides the controls.
    await page.mouse.click(next.x - 4, next.y + next.height / 2);
    await expect(viewer).toHaveAttribute('data-controls', 'shown');
    await page.mouse.move(box.x - 10, y);
    await page.mouse.down();
    await page.mouse.move(box.x - 10, y + 30, { steps: 3 });
    await page.mouse.up();
    // A wrong close lands asynchronously (history.back), so prove the viewer still handles keys.
    await page.keyboard.press('ArrowRight');
    await expect(viewer).not.toHaveAttribute('data-item-id', firstId ?? '');
    await expect(viewer).toHaveAttribute('data-controls', 'shown'); // any key shows them again
    // Retried: backdrop clicks are ignored right after opening.
    await expect(async () => {
      if ((await viewer.count()) > 0) await page.mouse.click(box.x / 2, y);
      await expect(viewer).toHaveCount(0, { timeout: 400 });
    }).toPass({ timeout: 5_000 });
    await expect(page.getByTestId('screen-review')).toBeVisible();
    await expect(firstSlide).toBeFocused();

    const editor = await openEditor(page, key);
    await editor.getByTestId('slide-remove').first().click();
    await expect(strip).toHaveCount(0); // the editor replaces the strip while open
    await expect(editor.getByTestId('carousel')).toHaveAttribute('data-count', String(count - 1));
    await editor.getByTestId('exclude-from-export').check();
    await expect(editor.getByTestId('exclude-from-export')).toBeChecked();
    await row(page, key).getByTestId('row-edit').click(); // «Готово»
    await expect(strip).toHaveAttribute('data-count', String(count - 1));
    await expect(page.getByTestId('error-blocking')).toHaveCount(0);
  });
});
