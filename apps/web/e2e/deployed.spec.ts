/**
 * Static-hosting contract (T22) — page load and response headers only (no trip is analyzed here;
 * `workers.spec.ts` covers the pipeline): cross-origin isolation, the production CSP, no request to
 * another origin while the app loads, and (deployed only) the model parts and cache headers. Runs against `vite preview` in every e2e run, and against the deployed site when
 * `DEPLOY_URL` is set (CI deploy job, docs/deploy.md) — there the headers come from the generated
 * `_headers` file, so this is the check that Cloudflare Pages applies them.
 */
import { expect, type Request, test } from '@playwright/test';

import { CACHE_RULES, contentSecurityPolicy } from '../build/securityHeaders';

const DEPLOYED = Boolean(process.env['DEPLOY_URL']);
/** First part of the split CLIP model (`tools/ml/install_app_models.py`). */
const MODEL_PART0 = '/models/clip-b32-openai/vision.quantized.onnx.part0';
/** Size of every part but the last: `MODEL_PART_BYTES` of analysis-web (24 MiB). */
const MODEL_PART_BYTES = 24 * 1024 * 1024;

/** `Cache-Control` configured for the `_headers` rule `path`. */
function cacheControlOf(path: string): string | undefined {
  return CACHE_RULES.find(([rule]) => rule === path)?.[1];
}

/** http(s) requests of the page and its workers to any origin but `origin`. */
function foreignRequests(requests: readonly Request[], origin: string): string[] {
  return requests
    .map((r) => r.url())
    .filter((url) => /^https?:/.test(url) && new URL(url).origin !== origin);
}

test.describe('static hosting: load and headers', () => {
  test('serves the app cross-origin isolated with the production CSP', async ({ page }) => {
    const response = await page.goto('/');

    expect(response?.status()).toBe(200);
    const headers = response?.headers() ?? {};
    expect(headers['content-security-policy']).toBe(contentSecurityPolicy(false));
    expect(headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(headers['cross-origin-embedder-policy']).toBe('require-corp');
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  });

  test('sends no request to another origin while the app loads', async ({ page, context }) => {
    // privacy: no media, metadata or telemetry leave the device (CLAUDE.md, prd privacy)
    const requests: Request[] = [];
    context.on('request', (r) => requests.push(r));

    await page.goto('/');
    await page.waitForLoadState('networkidle');

    const origin = new URL(page.url()).origin;
    expect(requests.length).toBeGreaterThan(0);
    expect(foreignRequests(requests, origin)).toEqual([]);
  });

  test('serves the full-size first model part and the configured cache headers when deployed', async ({
    request,
  }) => {
    test.skip(!DEPLOYED, 'cache headers and models are checked on the deployed site only');

    const part = await request.head(MODEL_PART0, { headers: { 'accept-encoding': 'identity' } });
    const html = await request.get('/');

    // A missing model falls back to index.html (200, text/html): size and type catch it.
    expect(part.status()).toBe(200);
    expect(part.headers()['content-length']).toBe(String(MODEL_PART_BYTES));
    expect(part.headers()['content-type'] ?? '').not.toContain('text/html');
    expect(part.headers()['cache-control']).toBe(cacheControlOf('/models/*'));
    expect(html.headers()['cache-control']).toBe(cacheControlOf('/'));
  });
});
